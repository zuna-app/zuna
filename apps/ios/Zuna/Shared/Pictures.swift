import ImageIO
import SwiftUI
import UIKit

/// Pictures from someone else, decoded here as the native app's `picture` (`state/picture.rs`)
/// decodes them: one over `maxPixels` by its header is refused, and an animation whose frames,
/// each its whole canvas, would come to more than `maxFrameBytes` shows its first frame alone.
/// Both are read before anything is decoded.
enum Pictures {
    static let maxPixels = 100_000_000
    static let maxFrameBytes = 256 << 20

    /// A picture no longer than `maxSide` pixels on its longer side, or at its own size with nil,
    /// with its frames when `animate` is set and it has more than one. Nil for what isn't a
    /// picture, or is too big.
    nonisolated static func decode(_ data: Data, maxSide: Int?, animate: Bool) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return decode(source, maxSide: maxSide, animate: animate)
    }

    nonisolated static func decode(_ url: URL, maxSide: Int?, animate: Bool) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return decode(source, maxSide: maxSide, animate: animate)
    }

    /// No larger than `wanted` pixels on its shorter side, as `ImageStore` asks: the longest side that
    /// makes, or nil when the picture is no bigger than that already.
    nonisolated static func maxSide(_ source: CGImageSource, shorterSide wanted: CGFloat) -> Int? {
        guard let (width, height) = size(source), CGFloat(min(width, height)) > wanted else { return nil }
        return Int((wanted * CGFloat(max(width, height)) / CGFloat(min(width, height))).rounded(.up))
    }

    nonisolated static func decode(_ source: CGImageSource, maxSide: Int?, animate: Bool) -> UIImage? {
        guard let (width, height) = size(source), width * height <= maxPixels else { return nil }
        let count = CGImageSourceGetCount(source)
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSide ?? max(width, height),
        ]
        if animate, count > 1, width * height * 4 * count <= maxFrameBytes {
            var frames: [CGImage] = []
            var delays: [Double] = []
            for index in 0..<count {
                guard let frame = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary) else { continue }
                frames.append(frame)
                delays.append(PictureFrames.delay(source, index))
            }
            if frames.count > 1 { return AnimatedImage.make(PictureFrames(frames: frames, delays: delays)) }
            if let first = frames.first { return UIImage(cgImage: first) }
            return nil
        }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }

    /// The first frame's size, from its header.
    private nonisolated static func size(_ source: CGImageSource) -> (Int, Int)? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0 else { return nil }
        return (width, height)
    }
}

/// An animation's frames, with each one's own time in the loop, which Core Animation plays as they
/// are rather than rounded to one rate, as `UIImage.animatedImage` would.
final class PictureFrames: @unchecked Sendable {
    private static let animationKey = "frames"
    /// The first frame.
    let still: UIImage
    let frames: [CGImage]
    /// Where each frame starts in the loop, from 0, and 1 for its end.
    let keyTimes: [NSNumber]
    let duration: CFTimeInterval

    init(frames: [CGImage], delays: [Double]) {
        still = UIImage(cgImage: frames[0])
        self.frames = frames
        duration = delays.reduce(0, +)
        var start = 0.0
        var keyTimes: [NSNumber] = [0]
        for delay in delays.dropLast() {
            start += delay
            keyTimes.append(NSNumber(value: start / duration))
        }
        self.keyTimes = keyTimes + [1]
    }

    var animated: Bool { frames.count > 1 }

    /// Plays the frames on a layer, in a loop begun at `begin`, in `CACurrentMediaTime`'s time.
    @MainActor
    func play(on layer: CALayer, from begin: CFTimeInterval = CACurrentMediaTime()) {
        layer.removeAnimation(forKey: Self.animationKey)
        guard animated else { return }
        let animation = CAKeyframeAnimation(keyPath: "contents")
        animation.values = frames
        animation.keyTimes = keyTimes
        animation.calculationMode = .discrete
        animation.duration = duration
        animation.repeatCount = .infinity
        animation.beginTime = layer.convertTime(begin, from: nil)
        // Kept through the app going to the background and back.
        animation.isRemovedOnCompletion = false
        layer.add(animation, forKey: Self.animationKey)
    }

    @MainActor
    static func stop(on layer: CALayer) {
        layer.removeAnimation(forKey: animationKey)
    }

    /// How long a frame shows, as browsers read it: very short delays mean 0.1 seconds.
    nonisolated static func delay(_ source: CGImageSource, _ index: Int) -> Double {
        let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
        let webp = properties?[kCGImagePropertyWebPDictionary] as? [CFString: Any]
        let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
        let png = properties?[kCGImagePropertyPNGDictionary] as? [CFString: Any]
        let value = (webp?[kCGImagePropertyWebPUnclampedDelayTime] ?? webp?[kCGImagePropertyWebPDelayTime]
            ?? gif?[kCGImagePropertyGIFUnclampedDelayTime] ?? gif?[kCGImagePropertyGIFDelayTime]
            ?? png?[kCGImagePropertyAPNGUnclampedDelayTime] ?? png?[kCGImagePropertyAPNGDelayTime]) as? Double ?? 0.1
        return value < 0.011 ? 0.1 : value
    }
}

/// A picture with more than one frame: its first, as any picture, and all of them to play.
final class AnimatedImage: UIImage, @unchecked Sendable {
    private(set) var frames: PictureFrames?

    nonisolated static func make(_ frames: PictureFrames) -> AnimatedImage {
        let image = AnimatedImage(cgImage: frames.frames[0])
        image.frames = frames
        return image
    }
}

extension UIImage {
    /// Its frames, when it's an animation to play.
    var playable: PictureFrames? {
        guard let frames = (self as? AnimatedImage)?.frames, frames.animated else { return nil }
        return frames
    }
}

/// A picture fitted or filling as `Image(uiImage:).resizable()` would be, playing it when it's an
/// animation, which SwiftUI's `Image` doesn't.
struct PictureView: View {
    let image: UIImage
    let mode: ContentMode

    var body: some View {
        if let frames = image.playable {
            Playing(frames: frames).aspectRatio(image.size, contentMode: mode)
        } else {
            Image(uiImage: image).resizable().aspectRatio(contentMode: mode)
        }
    }

    private struct Playing: UIViewRepresentable {
        let frames: PictureFrames

        func makeUIView(context: Context) -> UIImageView {
            let view = UIImageView()
            view.contentMode = .scaleToFill
            view.setContentHuggingPriority(.defaultLow, for: .horizontal)
            view.setContentHuggingPriority(.defaultLow, for: .vertical)
            view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
            show(in: view)
            return view
        }

        func updateUIView(_ view: UIImageView, context: Context) {
            if view.image !== frames.still { show(in: view) }
        }

        func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIImageView, context: Context) -> CGSize? {
            proposal.replacingUnspecifiedDimensions(by: frames.still.size)
        }

        private func show(in view: UIImageView) {
            view.image = frames.still
            frames.play(on: view.layer)
        }
    }
}

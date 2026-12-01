import SwiftUI
import UIKit

extension UIApplication {
    /// The scene on screen, or the first there is.
    var shownScene: UIWindowScene? {
        let scenes = connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    }

    /// What UIKit's own screens are presented over: whatever's on top in the shown scene's key window.
    var topViewController: UIViewController? {
        var top = shownScene?.windows.first(where: \.isKeyWindow)?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}

extension Binding {
    /// Whether an optional holds something, for what's shown while it does, such as a dialog
    /// `presenting` it: dismissing that empties it.
    @MainActor
    func isPresent<Wrapped>() -> Binding<Bool> where Value == Wrapped? {
        Binding<Bool>(get: { wrappedValue != nil }, set: { if !$0 { wrappedValue = nil } })
    }
}

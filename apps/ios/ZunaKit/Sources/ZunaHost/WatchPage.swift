import Foundation

/// The page a video watched together plays in, built from packages/watch (apps/ios/core-bundle/build.mjs), with
/// nothing in it but YouTube's player and what keeps it in step. The app loads it into a WKWebView.
public enum WatchPage {
    /// YouTube's privacy-enhanced player, which is all the page may frame.
    public static let youtube = "https://www.youtube-nocookie.com"

    /// The page, allowed to frame `player` alone: YouTube's, or in tests a fake of it.
    public static func html(player: String = youtube) -> String? {
        guard let url = Bundle.module.url(forResource: "watch", withExtension: "html"),
              let page = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return page.replacingOccurrences(of: "{{player}}", with: player)
    }

    /// What the app does about somewhere the page's web view is sent.
    public enum Navigation: Equatable, Sendable {
        /// It loads in the web view.
        case load
        /// It's refused there, and opens in the browser.
        case browser
        /// It's refused, and nothing else.
        case refuse
    }

    /// The page loads in the main frame, by itself (`plain`), and YouTube's frames inside it go where they
    /// will. Anywhere else the main frame or a new window is sent is refused, and opens in the browser only
    /// when it's a link someone pressed. What a script goes to by itself opens nothing: the browser is outside
    /// the app, and its proxy, so a frame could otherwise have it tell any site this device's address, and
    /// that a video is on, with nobody having touched anything.
    ///
    /// A link a script clicks comes as a link too (`link`), so one that would take the main frame elsewhere
    /// counts only with the touch or button WebKit says pressed it (`button`), which a script's click has
    /// none of. A new window (`inMainFrame` nil) needs none: with scripts kept from opening windows by
    /// themselves, WebKit asks for one only while someone is pressing something.
    public static func navigation(to url: URL?, inMainFrame: Bool?, page: URL, link: Bool, plain: Bool, button: Bool) -> Navigation {
        guard let url else { return .refuse }
        if inMainFrame == false { return .load }
        if url.host == page.host, plain { return .load }
        let pressed = link && (inMainFrame == nil || button)
        return pressed && ["http", "https"].contains(url.scheme) ? .browser : .refuse
    }
}

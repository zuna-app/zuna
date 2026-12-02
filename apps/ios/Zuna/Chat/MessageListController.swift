import SwiftUI
import UIKit
import ZunaModels

/// What the chat screen can ask of its list, and what it keeps for the list while the
/// chat is open, as the list is made again after leaving a jump.
@MainActor
final class MessageListBridge {
    var scrollToBottom: () -> Void = {}
    /// Going back from a window around an old message to the newest, which the list scrolls down to
    /// once they're in, rather than keeping its place as it does when a window gets more of itself.
    var toNewest = false
    /// The list has been shown once, which is when it opens at the first unread message.
    var opened = false
    /// The first unread message when the chat opened, with a line above it until the chat is left.
    var unreadLine: String?
    /// The newest message that's been on screen enough to count as read. Kept here, not in
    /// the screen's state: near the oldest message, measuring rows again can move the list
    /// by one, and drawing the screen again each time moved it again, many times a second.
    var seen = 0
}

/// The messages of a chat in a `UICollectionView` turned upside down, as chat
/// apps do: the newest message is item 0 at the bottom, older pages are added
/// past the end, so loading history and cells settling their size happen out
/// of sight instead of moving what's on screen.
final class MessageListController: UIViewController, UICollectionViewDelegate, UIGestureRecognizerDelegate {
    struct Input {
        var listKey: String
        var detached: Bool
        var items: [MessageView]
        /// Older messages are still to load, so the oldest here isn't where the chat starts.
        var hasMore: Bool
        var server: AppModel.ServerState
        var conversation: ConversationView
        var highlighted: String?
        /// The messages picked to act on together, or nil when not picking.
        var selection: [String]?
        /// The channel's message being edited where it is.
        var editing: String?
        var jump: JumpTarget?
        var actions: ChatActions
        /// On Telegram, the reactions each message takes, by its ID, as far as they're known.
        var reactions: [String: [String]]?
    }

    var model: AppModel!
    var images: ImageStore!
    var bridge: MessageListBridge!
    var onAtBottomChange: (Bool) -> Void = { _ in }
    var onNearOldest: () -> Void = {}
    /// Near the newest message of a window around an old one, where the page after it is wanted.
    var onNearNewest: () -> Void = {}
    var onJumpHandled: (String) -> Void = { _ in }
    /// The newest message that's been on screen enough to count as read.
    var onSeen: (Int) -> Void = { _ in }

    private var collectionView: UICollectionView!
    private var dataSource: UICollectionViewDiffableDataSource<Int, String>!
    private var input: Input?
    private var contexts: [String: MessageRowContext] = [:]
    /// Each message's `Markup.jumboSize`, kept while its text and emotes stay the same, as
    /// working it out for every loaded message on every update took 7 ms for a thousand.
    private var jumboSizes: [String: JumboSize] = [:]
    /// What every row shows apart from its own message, when the rows were last drawn.
    private var rowEnvironment: RowEnvironment?
    private var atBottom = true
    /// The message the list opened at, kept at the top of the screen as the list gets its
    /// size, which SwiftUI gives it only after the first update, until someone scrolls.
    private var openedAt: String?
    private var placedHeight: CGFloat = 0
    /// Gliding to the newest message, which keeping the list in place would cut short, as
    /// reading on the way updates the list.
    private var scrollingDown = false
    /// Messages that came in at the newest end while the chat was open, and when, which fade
    /// in as the desktop's `.msg.is-fresh` does.
    private var fresh: [String: CFTimeInterval] = [:]
    private var seen = 0
    private var seenPending = false
    private var handledJump: Int?
    private var swiping: (cell: MessageCell, message: MessageView)?
    /// A tap where there's no message, as above the first one.
    private var backgroundTap: UITapGestureRecognizer?
    private let replyFeedback = UIImpactFeedbackGenerator(style: .medium)

    private static let groupWindow = 5 * 60 * 1000
    private static let flip = CGAffineTransform(scaleX: 1, y: -1)

    override func viewDidLoad() {
        super.viewDidLoad()
        let layout = ChatLayout { _, _ in
            let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .estimated(64))
            let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [NSCollectionLayoutItem(layoutSize: size)])
            return NSCollectionLayoutSection(group: group)
        }
        collectionView = ChatCollectionView(frame: view.bounds, collectionViewLayout: layout)
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        collectionView.backgroundColor = .clear
        collectionView.transform = Self.flip
        collectionView.contentInsetAdjustmentBehavior = .never
        // Upside down, the top of the content is the newest message, at the bottom of the screen.
        collectionView.contentInset = UIEdgeInsets(top: 10, left: 0, bottom: 8, right: 0)
        collectionView.scrollsToTop = false
        collectionView.keyboardDismissMode = .interactive
        collectionView.delegate = self
        collectionView.accessibilityIdentifier = A11y.Chat.list
        view.addSubview(collectionView)

        // Swiping a message to the left answers it, as in Telegram.
        let swipe = UIPanGestureRecognizer(target: self, action: #selector(swiped(_:)))
        swipe.delegate = self
        collectionView.addGestureRecognizer(swipe)

        // A tap on the chat where there's no message puts the keyboard away, as a tap beside one does (`MessageRow`).
        let tap = UITapGestureRecognizer(target: self, action: #selector(tappedBackground))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        collectionView.addGestureRecognizer(tap)
        backgroundTap = tap

        let registration = UICollectionView.CellRegistration<MessageCell, String> { [weak self] cell, _, id in
            guard let self, let input, let context = contexts[id] else { return }
            // A cell taken for another message starts at rest.
            if cell.messageId != id {
                cell.messageId = id
                cell.swipe.offset = 0
                cell.swipe.armed = false
            }
            let swipe = cell.swipe
            let actions = rowActions(input.actions)
            cell.contentConfiguration = UIHostingConfiguration {
                MessageRow(context: context, server: input.server, actions: actions)
                    .environment(self.model)
                    .environment(self.images)
                    .environment(swipe)
            }
            .margins(.all, 0)
            cell.contentView.transform = Self.flip
        }
        dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) { collectionView, indexPath, id in
            collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
        }
    }

    func update(_ input: Input) {
        loadViewIfNeeded()
        let previous = self.input
        self.input = input
        // A chat with unread messages opens at the first, as Telegram's does, under a line
        // that stays until the chat is left. Decided once, from what's loaded then.
        var openAt: String?
        if !bridge.opened {
            bridge.opened = true
            if !input.detached, input.conversation.unread > 0 {
                let selfId = input.server.me?.userId
                let blocked = input.server.prefs.blocked ?? []
                bridge.unreadLine = input.items.first { AppModel.isUnread($0, ownRead: input.conversation.ownRead, selfId: selfId, blocked: blocked) }?.id
                openAt = bridge.unreadLine
            }
        }
        let oldContexts = contexts
        rebuildContexts()
        let ids = input.items.reversed().map(\.id)
        let oldIds = dataSource.snapshot().itemIdentifiers
        var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
        snapshot.appendSections([0])
        snapshot.appendItems(ids)
        // Only rows whose message or place changed are drawn again, each of which parses its
        // text again, unless what every row shows changed, as someone's name or the emotes.
        // The chat's screen updates the list on anything about the server, as someone typing.
        let environment = RowEnvironment(input)
        let everything = environment != rowEnvironment
        rowEnvironment = environment
        let kept = Set(oldIds).intersection(ids)
        let changed = everything ? Array(kept) : kept.filter { oldContexts[$0] != contexts[$0] }
        if !changed.isEmpty { snapshot.reconfigureItems(changed) }
        if ids == oldIds, changed.isEmpty, !oldIds.isEmpty {
            handleJump()
            if input.editing != previous?.editing { revealEditing() }
            noteSeen()
            return
        }

        // Messages that came in at the newest end fade in, as on the desktop, and the list
        // glides to them while it's there. Anything else, as older pages or going back to the
        // newest messages, just appears.
        // Back from a window around an old message to the newest, which take its place: at the newest.
        let returned = bridge.toNewest && !input.detached
        if returned { bridge.toNewest = false }
        // More of such a window, older or newer, which comes in out of sight: what's on screen stays put.
        let paging = previous?.detached == true && !returned
        let added = returned || paging ? 0 : oldIds.first.flatMap { ids.firstIndex(of: $0) } ?? 0
        let now = CACurrentMediaTime()
        fresh = fresh.filter { now - $0.value < 0.12 }
        for id in ids.prefix(added) { fresh[id] = now }
        // Sending always brings you to the newest message, at once, from where yours glides in
        // as the desktop's does. Only this device's own copy is still sending: one written on
        // another of your devices leaves the reader in place.
        let sent = previous != nil && input.items.last.map { $0.id != oldIds.first && $0.senderId == input.server.me?.userId && $0.status == .sending } == true
        if sent, added > 0, !atBottom { scrollToBottom(animated: false) }
        let animate = added > 0 && atBottom && !model.reduceMotion
        let anchor = returned || oldIds.isEmpty ? nil : paging ? visibleAnchor() : atBottom || scrollingDown ? nil : visibleAnchor()
        // Coming back to a chat that was scrolled up shows the same messages again.
        if oldIds.isEmpty, !input.detached {
            openedAt = openAt ?? model.savedPositions[input.listKey]
        }
        let apply = { [weak self] in
            guard let self else { return }
            dataSource.apply(snapshot, animatingDifferences: animate) { [weak self] in
                guard let self else { return }
                if let anchor { restore(anchor) }
                if oldIds.isEmpty { placeOpening() }
                if returned { scrollToBottom(animated: false) }
                // Sent from older messages than the newest, which the list went back to.
                if sent, added == 0 { scrollToBottom(animated: false) }
                handleJump()
                if input.editing != previous?.editing { revealEditing() }
                noteSeen()
            }
        }
        // The desktop's glide, 180 ms on its `--ease-out`, as a critically damped spring, which
        // follows it to within 4% all the way, and which the list's own animation inside takes on.
        // A spring, as it carries on to where a row ends up when its size settles a moment later:
        // on a curve, the rows stopped 4 points short and jumped there at the end.
        if animate { UIView.animate(springDuration: 0.145, bounce: 0, animations: apply) } else { apply() }
    }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        // A cell used again may still be fading in for the message it showed before.
        cell.contentView.layer.removeAnimation(forKey: "fresh")
        guard let id = dataSource.itemIdentifier(for: indexPath), let since = fresh[id], !model.reduceMotion,
              CACurrentMediaTime() - since < 0.12 else { return }
        // As `.msg.is-fresh`: over 120 ms with CSS's `ease`, from the frame it's first drawn in,
        // with the glide. Laying out its row takes a frame or two, which counted from when it
        // came was a quarter of the fade gone before it showed.
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0
        fade.toValue = 1
        fade.duration = 0.12
        fade.timingFunction = CAMediaTimingFunction(controlPoints: 0.25, 0.1, 0.25, 1)
        cell.contentView.layer.add(fade, forKey: "fresh")
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard view.window != nil, collectionView.bounds.height != placedHeight else { return }
        placedHeight = collectionView.bounds.height
        placeOpening()
        revealEditing()
        noteSeen()
    }

    /// Keeps the message being edited in place on screen, as the keyboard comes up and the list gets shorter.
    private func revealEditing() {
        guard let id = input?.editing, let index = dataSource.snapshot().indexOfItem(id) else { return }
        let indexPath = IndexPath(item: index, section: 0)
        collectionView.layoutIfNeeded()
        guard let frame = collectionView.layoutAttributesForItem(at: indexPath)?.frame,
              !collectionView.bounds.inset(by: collectionView.adjustedContentInset).contains(frame) else { return }
        collectionView.scrollToItem(at: indexPath, at: .centeredVertically, animated: true)
    }

    /// Grouping and day separators depend on the neighbors, so every row's context is rebuilt.
    private func rebuildContexts() {
        guard let input else { return }
        let items = input.items
        let selfId = input.server.me?.userId ?? ""
        let readUpTo = input.conversation.readUpTo(selfId: selfId)
        let channel = input.conversation.kind == .channel
        // Each message's day, worked out once rather than for each pair it's compared in.
        let days = items.map { Format.day($0.createdAt) }
        var result: [String: MessageRowContext] = [:]
        var sizes: [String: JumboSize] = [:]
        sizes.reserveCapacity(items.count)
        for (index, message) in items.enumerated() {
            let showDay = index == 0 || days[index - 1] != days[index]
            // The unread line starts a run of its own, under its name, as Telegram's does.
            let continues = !showDay && message.id != bridge.unreadLine && Self.continues(items[index - 1], message)
            let continued = index + 1 < items.count && days[index + 1] == days[index] && items[index + 1].id != bridge.unreadLine && Self.continues(message, items[index + 1])
            let own = message.senderId == selfId
            var jumbo = 0
            if message.attachments.isEmpty, message.deletedAt == nil {
                let known = jumboSizes[message.id].flatMap { $0.text == message.text && $0.emotes == message.emotes ? $0 : nil }
                let size = known ?? JumboSize(text: message.text, emotes: message.emotes, size: Markup.jumboSize(message.text, emotes: message.emotes))
                sizes[message.id] = size
                jumbo = size.size
            }
            result[message.id] = MessageRowContext(
                message: message,
                showDay: showDay,
                // In a channel a reply starts a run of its own, under its name, as in Discord.
                grouped: !(channel && message.reply != nil) && continues,
                lastInGroup: !continued,
                own: own,
                isGroup: input.conversation.kind != .dm,
                // Only what tells this row's ticks apart: read or not once sent, and whether
                // reading is known at all while sending.
                readUpTo: own && readUpTo >= 0 ? message.seq.map { readUpTo >= $0 ? $0 : $0 - 1 } ?? 0 : -1,
                unreadLine: message.id == bridge.unreadLine,
                highlighted: input.highlighted == message.id,
                selecting: input.selection != nil,
                selected: input.selection?.contains(message.id) ?? false,
                channel: channel,
                reactions: input.reactions.map { offered in offered[message.id].map { .only($0) } ?? .asking } ?? .any,
                startOfChat: index == 0 && !input.hasMore,
                editing: input.editing == message.id,
                jumbo: jumbo
            )
        }
        contexts = result
        jumboSizes = sizes
    }

    private struct JumboSize {
        let text: String
        let emotes: [String: EmoteRef]
        let size: Int
    }

    /// A message continues the one before it, on the same day: same sender, within five minutes. One
    /// that hasn't opened yet has no known author, so it's nobody's run, and nothing carries on from it.
    private static func continues(_ a: MessageView, _ b: MessageView) -> Bool {
        guard a.system == nil, b.system == nil, !a.senderId.isEmpty else { return false }
        return a.senderId == b.senderId && b.createdAt - a.createdAt < groupWindow
    }

    /// The chat's actions for a row, reaching whatever the chat gives when they're used: a row
    /// is drawn again only when what it shows changes, and the chat's own actions hold what it
    /// knew when they were made, as who has read what.
    private func rowActions(_ given: ChatActions) -> ChatActions {
        ChatActions(
            jump: { [weak self] in self?.input?.actions.jump($0) },
            open: { [weak self] in self?.input?.actions.open($0, $1) },
            react: { [weak self] in self?.input?.actions.react($0, $1, $2) },
            retry: { [weak self] in self?.input?.actions.retry($0) },
            mention: { [weak self] in self?.input?.actions.mention($0) },
            emoteCard: { [weak self] in self?.input?.actions.emoteCard($0, $1, $2) },
            reply: { [weak self] in self?.input?.actions.reply($0) },
            forward: { [weak self] in self?.input?.actions.forward($0) },
            select: { [weak self] in self?.input?.actions.select($0) },
            edit: { [weak self] in self?.input?.actions.edit($0) },
            pin: { [weak self] in self?.input?.actions.pin($0, $1) },
            delete: { [weak self] in self?.input?.actions.delete($0) },
            discard: { [weak self] in self?.input?.actions.discard($0) },
            press: { [weak self] in self?.input?.actions.press($0, $1, $2) },
            pickReaction: { [weak self] in self?.input?.actions.pickReaction($0) },
            prepareReactions: { [weak self] in self?.input?.actions.prepareReactions($0) },
            readers: { [weak self] in self?.input?.actions.readers($0) ?? [] },
            reactedBy: { [weak self] in self?.input?.actions.reactedBy($0) ?? "" },
            openChat: { [weak self] in self?.input?.actions.openChat($0) },
            moderates: given.moderates,
            deletesAny: given.deletesAny,
            editChannel: given.editChannel == nil ? nil : { [weak self] in self?.input?.actions.editChannel?() },
            readOnly: given.readOnly,
            reacts: given.reacts,
            pins: given.pins,
            writes: given.writes
        )
    }

    /// What of the server and the chat any row may show apart from its own message: when this
    /// changes, every row is drawn again. People are compared by what rows show of them, their
    /// names, pictures and roles, whose colours a channel's names take, so someone coming online
    /// redraws none.
    private struct RowEnvironment: Equatable {
        let entry: ServerEntry
        let selfId: String?
        let mentionable: [String: String]
        let emotes: EmoteSet
        let blocked: [String]?
        let users: [String: UserView]
        let roles: [RoleView]
        /// The channel, whose welcome shows above its oldest message.
        let channel: ChannelView?
        let moderates: Bool
        let canEditChannel: Bool
        /// What this person's role lets them do to messages here.
        let reacts: Bool
        let pins: Bool
        let writes: Bool

        @MainActor init(_ input: Input) {
            entry = input.server.entry
            selfId = input.server.me?.userId
            mentionable = input.server.mentionable
            emotes = input.server.emotes
            blocked = input.server.prefs.blocked
            users = input.server.users
            roles = input.server.roles
            channel = input.server.channels.first { $0.id == input.conversation.groupId }
            moderates = input.actions.moderates
            canEditChannel = input.actions.editChannel != nil
            reacts = input.actions.reacts
            pins = input.actions.pins
            writes = input.actions.writes
        }

        static func == (a: Self, b: Self) -> Bool {
            a.entry == b.entry && a.selfId == b.selfId && a.mentionable == b.mentionable && a.emotes == b.emotes
                && a.blocked == b.blocked && a.channel == b.channel && a.moderates == b.moderates
                && a.canEditChannel == b.canEditChannel && a.reacts == b.reacts && a.pins == b.pins && a.writes == b.writes
                && a.roles == b.roles && samePeople(a.users, b.users)
        }

        private static func samePeople(_ a: [String: UserView], _ b: [String: UserView]) -> Bool {
            a.count == b.count && a.allSatisfy { id, user in
                guard let other = b[id] else { return false }
                return other.displayName == user.displayName && other.avatar == user.avatar && other.role == user.role
            }
        }
    }

    // MARK: Scrolling

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        guard let input, !input.detached else { return }
        if atBottom {
            model.savedPositions[input.listKey] = nil
        } else if let top = collectionView.indexPathsForVisibleItems.max(), let id = dataSource.itemIdentifier(for: top) {
            model.savedPositions[input.listKey] = id
        }
    }

    func scrollToBottom(animated: Bool) {
        openedAt = nil
        let bottom = CGPoint(x: 0, y: -collectionView.adjustedContentInset.top)
        scrollingDown = animated && collectionView.contentOffset != bottom
        collectionView.setContentOffset(bottom, animated: animated)
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        scrollingDown = false
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        openedAt = nil
        scrollingDown = false
    }

    private func handleJump() {
        guard let jump = input?.jump, jump.nonce != handledJump,
              let index = dataSource.snapshot().indexOfItem(jump.messageId) else { return }
        handledJump = jump.nonce
        openedAt = nil
        collectionView.layoutIfNeeded()
        collectionView.scrollToItem(at: IndexPath(item: index, section: 0), at: .centeredVertically, animated: false)
        DispatchQueue.main.async { [weak self] in self?.onJumpHandled(jump.messageId) }
    }

    /// The first message on screen and where it is, so updates elsewhere don't move it.
    private func visibleAnchor() -> (id: String, offset: CGFloat)? {
        guard let indexPath = collectionView.indexPathsForVisibleItems.min(),
              let id = dataSource.itemIdentifier(for: indexPath),
              let attributes = collectionView.layoutAttributesForItem(at: indexPath) else { return nil }
        return (id, attributes.frame.minY - collectionView.contentOffset.y)
    }

    private func restore(_ anchor: (id: String, offset: CGFloat)) {
        guard let index = dataSource.snapshot().indexOfItem(anchor.id) else { return }
        collectionView.layoutIfNeeded()
        guard let attributes = collectionView.layoutAttributesForItem(at: IndexPath(item: index, section: 0)) else { return }
        collectionView.contentOffset.y = attributes.frame.minY - anchor.offset
    }

    /// Puts the message the list opened at at the top of the screen, or as near as the list
    /// goes. The rows on the way settle their sizes as they're laid out, so a second pass puts it right.
    private func placeOpening() {
        guard let openedAt, let index = dataSource.snapshot().indexOfItem(openedAt) else { return }
        for _ in 0..<2 {
            collectionView.layoutIfNeeded()
            guard let frame = collectionView.layoutAttributesForItem(at: IndexPath(item: index, section: 0))?.frame else { return }
            let inset = collectionView.adjustedContentInset
            let lowest = -inset.top
            let highest = max(lowest, collectionView.contentSize.height + inset.bottom - collectionView.bounds.height)
            // Upside down, the top of the screen is the bottom of the scroll view.
            collectionView.contentOffset.y = min(max(frame.maxY - collectionView.bounds.height, lowest), highest)
        }
    }

    /// Tells the screen the newest message that's been on screen enough to count as read:
    /// all of it, or most of the screen, as on the desktop. At the newest message, everything.
    private func noteSeen() {
        // Before the list is on screen it has no size of its own yet.
        guard view.window != nil, placedHeight > 0, let input else { return }
        var newest = 0
        if atBottom, !input.detached {
            newest = input.items.last { $0.seq != nil && !$0.id.hasPrefix("sys-") }?.seq ?? 0
        } else {
            // Upside down, a row's bottom on screen is the top of its frame.
            let bounds = collectionView.bounds
            for indexPath in collectionView.indexPathsForVisibleItems {
                guard let frame = collectionView.layoutAttributesForItem(at: indexPath)?.frame,
                      frame.maxY > bounds.minY, frame.minY < bounds.maxY,
                      frame.minY >= bounds.minY - 1 || frame.maxY >= bounds.midY,
                      let id = dataSource.itemIdentifier(for: indexPath), !id.hasPrefix("sys-"),
                      let seq = contexts[id]?.message.seq else { continue }
                newest = max(newest, seq)
            }
        }
        guard newest != seen else { return }
        seen = newest
        // Once a turn, with where the list ended up: it passes other places as it settles.
        guard !seenPending else { return }
        seenPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            seenPending = false
            onSeen(seen)
        }
    }

    // MARK: Taps and swipes

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        gesture !== backgroundTap || collectionView.indexPathForItem(at: touch.location(in: collectionView)) == nil
    }

    @objc private func tappedBackground() {
        Keyboard.dismiss()
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        // Not while picking messages, where a tap picks one.
        if input?.selection != nil { return false }
        // Nothing in an opened backup is answered.
        // Swiping replies, which nothing does in an opened backup, nor where this person's role may not write.
        if gesture is UIPanGestureRecognizer, input?.actions.readOnly == true || input?.actions.writes == false { return false }
        guard let pan = gesture as? UIPanGestureRecognizer else { return true }
        let velocity = pan.velocity(in: collectionView)
        // Only a mostly sideways swipe to the left, so scrolling stays as it was.
        return velocity.x < 0 && abs(velocity.x) > abs(velocity.y) * 1.5
    }

    /// The row follows through its `RowSwipe`: a transform on the cell's content view
    /// doesn't last, as the cell sets that view's frame again whenever it lays out.
    @objc private func swiped(_ gesture: UIPanGestureRecognizer) {
        switch gesture.state {
        case .began:
            let point = gesture.location(in: collectionView)
            guard let indexPath = collectionView.indexPathForItem(at: point),
                  let cell = collectionView.cellForItem(at: indexPath) as? MessageCell,
                  let id = dataSource.itemIdentifier(for: indexPath),
                  let message = input?.items.first(where: { $0.id == id }),
                  message.seq != nil, message.deletedAt == nil, message.status == .sent, message.system == nil else { return }
            swiping = (cell, message)
            replyFeedback.prepare()
        case .changed:
            guard let swiping, swiping.cell.messageId == swiping.message.id else { return }
            let threshold = RowSwipe.threshold
            let pull = max(0, -gesture.translation(in: collectionView).x)
            // Under the finger to the threshold, then less and less, as Telegram's does.
            let shown = pull <= threshold ? pull : threshold + (1 - 1 / ((pull - threshold) * 0.4 / 600 + 1)) * 600
            let swipe = swiping.cell.swipe
            swipe.offset = -shown
            if (pull >= threshold) != swipe.armed {
                swipe.armed.toggle()
                // Felt as it passes the threshold, so it's known that letting go answers.
                if swipe.armed { replyFeedback.impactOccurred() }
            }
        case .ended, .cancelled, .failed:
            guard let swiping else { return }
            self.swiping = nil
            let swipe = swiping.cell.swipe
            if gesture.state == .ended, swipe.armed, swiping.cell.messageId == swiping.message.id {
                input?.actions.reply(swiping.message)
            }
            withAnimation(.smooth(duration: 0.3)) {
                swipe.offset = 0
                swipe.armed = false
            }
        default:
            break
        }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        let bottom = scrollView.contentOffset.y <= -scrollView.adjustedContentInset.top + 64
        // Scrolling also happens while SwiftUI updates the list, when its state can't change, so these wait a turn.
        if bottom != atBottom {
            atBottom = bottom
            DispatchQueue.main.async { [weak self] in self?.onAtBottomChange(bottom) }
        }
        noteSeen()
        let remaining = scrollView.contentSize.height - (scrollView.contentOffset.y + scrollView.bounds.height)
        if remaining < 800 {
            DispatchQueue.main.async { [weak self] in self?.onNearOldest() }
        }
        // Upside down, the newest end is the top of the content.
        if input?.detached == true, scrollView.contentOffset.y + scrollView.adjustedContentInset.top < 800 {
            DispatchQueue.main.async { [weak self] in self?.onNearNewest() }
        }
    }
}

/// The list's layout, which brings new messages up from under the composer with the rest of
/// the list, as the desktop's glides to them, instead of fading them in where they land.
private final class ChatLayout: UICollectionViewCompositionalLayout {
    private var inserted: Set<IndexPath> = []

    override func prepare(forCollectionViewUpdates updateItems: [UICollectionViewUpdateItem]) {
        super.prepare(forCollectionViewUpdates: updateItems)
        inserted = Set(updateItems.compactMap { $0.updateAction == .insert ? $0.indexPathAfterUpdate : nil })
    }

    override func finalizeCollectionViewUpdates() {
        super.finalizeCollectionViewUpdates()
        inserted = []
    }

    override func initialLayoutAttributesForAppearingItem(at itemIndexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        let attributes = super.initialLayoutAttributesForAppearingItem(at: itemIndexPath)
        guard inserted.contains(itemIndexPath), let below = attributes?.copy() as? UICollectionViewLayoutAttributes else { return attributes }
        // The new messages at the newest end, which push the rest up by as much as they're tall.
        var pushed: CGFloat = 0
        var index = 0
        while inserted.contains(IndexPath(item: index, section: 0)) {
            pushed += layoutAttributesForItem(at: IndexPath(item: index, section: 0))?.size.height ?? 0
            index += 1
        }
        guard itemIndexPath.item < index else { return attributes }
        // Upside down, below on screen is up here: from that far, so they move with the rest.
        // Moved by a transform, as the cell taking its size puts its frame back where it lands.
        // Their fade is the cell's own, shorter than the glide (`collectionView(_:willDisplay:forItemAt:)`).
        below.transform = CGAffineTransform(translationX: 0, y: -pushed)
        below.alpha = 1
        return below
    }
}

/// A message's cell, which keeps how far its message is pulled to answer it.
private final class MessageCell: UICollectionViewCell {
    let swipe = RowSwipe()
    var messageId: String?
}

/// Upside down, the cells' order is newest first; VoiceOver reads them top to bottom, as they look.
private final class ChatCollectionView: UICollectionView {
    private var cellsOnScreen: [UICollectionViewCell] {
        visibleCells.sorted { $0.convert($0.bounds, to: nil).minY < $1.convert($1.bounds, to: nil).minY }
    }

    override func accessibilityElementCount() -> Int {
        cellsOnScreen.count
    }

    override func accessibilityElement(at index: Int) -> Any? {
        let cells = cellsOnScreen
        return cells.indices.contains(index) ? cells[index] : nil
    }

    override func index(ofAccessibilityElement element: Any) -> Int {
        guard let cell = element as? UICollectionViewCell else { return NSNotFound }
        return cellsOnScreen.firstIndex(of: cell) ?? NSNotFound
    }
}

/// The list in SwiftUI.
struct MessageListView: UIViewControllerRepresentable {
    @Environment(AppModel.self) private var model
    @Environment(ImageStore.self) private var images
    let input: MessageListController.Input
    let bridge: MessageListBridge
    let onAtBottomChange: (Bool) -> Void
    let onNearOldest: () -> Void
    var onNearNewest: () -> Void = {}
    let onJumpHandled: (String) -> Void
    let onSeen: (Int) -> Void

    func makeUIViewController(context: Context) -> MessageListController {
        let controller = MessageListController()
        controller.model = model
        controller.images = images
        controller.bridge = bridge
        bridge.scrollToBottom = { [weak controller] in controller?.scrollToBottom(animated: true) }
        return controller
    }

    func updateUIViewController(_ controller: MessageListController, context: Context) {
        controller.onAtBottomChange = onAtBottomChange
        controller.onNearOldest = onNearOldest
        controller.onNearNewest = onNearNewest
        controller.onJumpHandled = onJumpHandled
        controller.onSeen = onSeen
        controller.update(input)
    }
}

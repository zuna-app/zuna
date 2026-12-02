import SwiftUI
import ZunaModels

/// The palette's colours' names, by number, for those who can't see them, and "No colour" for 0.
enum RoleColours {
    /// None, then the palette's twelve, as a role's editor offers them.
    static let all = Array(0...Theme.roleColours.count)

    static func name(_ colour: Int) -> String {
        switch colour {
        case 1: t("roles.colours.red")
        case 2: t("roles.colours.orange")
        case 3: t("roles.colours.amber")
        case 4: t("roles.colours.green")
        case 5: t("roles.colours.teal")
        case 6: t("roles.colours.cyan")
        case 7: t("roles.colours.blue")
        case 8: t("roles.colours.indigo")
        case 9: t("roles.colours.violet")
        case 10: t("roles.colours.pink")
        case 11: t("roles.colours.brown")
        case 12: t("roles.colours.grey")
        default: t("serverSettings.roles.noColour")
        }
    }
}

/// A role's colour as a dot, or a ring for none.
struct RoleDot: View {
    let colour: Int
    var size: CGFloat = 12

    var body: some View {
        Group {
            if let fill = Theme.roleColour(colour) {
                Circle().fill(fill)
            } else {
                Circle().strokeBorder(Theme.text3, lineWidth: 1.5)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Someone's role, small, beside their name: a crown for the owner's, a dot for any other, and its
/// name in its colour. Nobody shows Member's, which everyone holds who holds no other.
struct RoleChip: View {
    let role: RoleView

    var body: some View {
        HStack(spacing: 4) {
            if role.builtin == .owner {
                Image(systemName: "crown.fill").font(.caption2).accessibilityHidden(true)
            } else {
                RoleDot(colour: role.colour, size: 7)
            }
            Text(role.shownName).lineLimit(1)
        }
        .font(.caption)
        .foregroundStyle(Theme.roleColour(role.colour) ?? Theme.text2)
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(Theme.bg4, in: .capsule)
        .fixedSize()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(A11y.Roles.chip)
    }
}

extension AppModel.ServerState {
    /// Someone's role, as the server lists it, unless it's Member's, which nobody shows.
    func shownRole(_ user: UserView?) -> RoleView? {
        guard let user, !user.deleted, let role = roles.of(user), role.builtin != .member else { return nil }
        return role
    }

    /// Someone's name in a channel: in their role's colour when it has one, or the colour their ID gives.
    func nameColour(_ userId: String) -> Color {
        Theme.roleColour(roles.of(users[userId])?.colour) ?? Theme.nameColor(userId)
    }
}

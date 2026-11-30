import XCTest

/// Encrypted backups (docs/BACKUPS_PLAN.md): one made under Your data with its own key, and the
/// core's fixture of version 1 opened in Connections into an entry of its own, which is only read.
final class BackupTests: XCTestCase {
    private let zuna = AppUnderTest()
    /// The fixture's key, as packages/core/test/fixtures/backup/v1.json has it.
    private let fixtureKey = "YGCM-M9F0-NXZD-FMGW-A9KT-8AX4-HN1N-SHPN-V58M-QYZW-84TS-6BSX-Z5CG"
    /// Its group, and its first message, from alice: "Hello, Bob".
    private let fixtureGroup = "group:" + String(repeating: "1", count: 32)
    private let fixtureMessage = String(repeating: "c1", count: 16)

    override func setUp() {
        continueAfterFailure = false
    }

    /// The sheet's main button, below what it asks, scrolled to where it can be pressed.
    private func submitButton() -> XCUIElement {
        let submit = zuna.element(A11y.Backup.submit)
        for _ in 0..<4 where !(submit.exists && submit.isHittable) {
            zuna.app.swipeUp()
        }
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        return submit
    }

    private func openSettings(_ row: String) {
        zuna.tab("Settings").tap()
        let item = zuna.element(row)
        XCTAssertTrue(item.waitForExistence(timeout: 10))
        item.tap()
    }

    func testMakesABackupWithItsOwnKey() throws {
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openSettings(A11y.Settings.serverData)
        let make = zuna.element(A11y.Backup.make)
        XCTAssertTrue(make.waitForExistence(timeout: 10))
        make.tap()

        // What it holds is said first, and its key is shown once, as a recovery key is written.
        XCTAssertTrue(zuna.element(A11y.Backup.contents).waitForExistence(timeout: 10))
        let key = zuna.element(A11y.Backup.key)
        XCTAssertTrue(key.waitForExistence(timeout: 5))
        XCTAssertNotNil(key.label.range(of: #"^[0-9A-Z]{4}(-[0-9A-Z]{1,4})+$"#, options: .regularExpression), key.label)
        zuna.screenshot("150-backup-key")

        // A password has to be as long and strong as an account's.
        zuna.element(A11y.Backup.usePassword).tap()
        zuna.type("short", into: A11y.Backup.password)
        zuna.type("short", into: A11y.Backup.confirm)
        XCTAssertFalse(submitButton().isEnabled)
        zuna.element(A11y.Backup.useKey).tap()
        let submit = submitButton()
        XCTAssertTrue(submit.isEnabled)
        submit.tap()

        // Made into the app's own folder, named for the server and the day, then offered to Files.
        var made = "none"
        try waitFor("the backup to be made", timeout: 60) {
            made = try self.zuna.madeBackup()
            return made != "none"
        }
        XCTAssertTrue(made.contains(".zunabackup ZUNABKP1 "), made)
    }

    func testOpensABackupThatIsOnlyRead() throws {
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openSettings(A11y.Settings.connections)
        XCTAssertTrue(zuna.element(A11y.Backup.open).waitForExistence(timeout: 10))

        // Chosen in Files, as far as the app can tell, from a folder of the test's.
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "v1", withExtension: "zunabackup"))
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent("Fixture server-2026-11-30.zunabackup")
        try FileManager.default.copyItem(at: fixture, to: file)
        try zuna.pickBackup(file)

        // A wrong key opens nothing, and the right one opens it into an entry of its own.
        let secret = zuna.element(A11y.Backup.secret)
        XCTAssertTrue(secret.waitForExistence(timeout: 10))
        zuna.type("AAAA-BBBB-CCCC", into: A11y.Backup.secret)
        submitButton().tap()
        XCTAssertTrue(zuna.element(A11y.Backup.error).waitForExistence(timeout: 20))
        zuna.type(fixtureKey, into: A11y.Backup.secret, clearing: true)
        submitButton().tap()
        let notice = zuna.element(A11y.ChatList.archiveNotice)
        XCTAssertTrue(notice.waitForExistence(timeout: 20))
        XCTAssertEqual(try zuna.serverCount(), 2)
        zuna.screenshot("151-backup-opened")

        // Its chat is read, with a banner where the message box would be.
        let row = zuna.element(A11y.ChatList.row(fixtureGroup))
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(zuna.element(A11y.Composer.archive).waitForExistence(timeout: 10))
        XCTAssertFalse(zuna.element(A11y.Composer.input).exists)
        let message = zuna.element(A11y.Chat.text(fixtureMessage))
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        XCTAssertEqual(message.label, "Hello, Bob")
        zuna.screenshot("152-backup-chat")

        // Its menu copies, and changes nothing.
        let copy = zuna.app.buttons["Copy text"]
        for _ in 0..<3 where !copy.exists {
            message.press(forDuration: 1.0)
            _ = copy.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(copy.exists, "no Copy text in the menu")
        for changes in ["Reply", "Forward", "Select", "Pin", "Delete for everyone", "Edit"] {
            XCTAssertFalse(zuna.app.buttons[changes].exists, changes)
        }
        copy.tap()

        // Removed from its title's menu, after asking.
        zuna.app.navigationBars.buttons.element(boundBy: 0).tap()
        let title = zuna.element(A11y.Shell.title)
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        title.tap()
        let remove = zuna.element(A11y.ChatList.removeArchive)
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        remove.tap()
        let confirm = zuna.app.buttons["Remove backup"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        try waitFor("the backup to go") { try self.zuna.serverCount() == 1 }
    }
}

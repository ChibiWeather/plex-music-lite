import Foundation
import AppIntents
import Capacitor

/*
 Siri and Shortcuts commands for Chibimonk.
 Each command is passed to the web app (app.js) as a "command" event on the ChibiVoice plugin.
 The web app sends its playlist names back with setPlaylists, so Siri knows them.
*/

// Holds a command until the web app is listening (for example when Siri launches the app).
enum ChibiVoiceHub {
    static weak var plugin: ChibiVoicePlugin?
    static var pending: [[String: Any]] = []

    static func send(_ cmd: [String: Any]) {
        DispatchQueue.main.async {
            if let p = plugin { p.notifyListeners("command", data: cmd, retainUntilConsumed: true) } else { pending.append(cmd) }
        }
    }

    static let playlistsKey = "chibiVoicePlaylists"
    @available(iOS 16.0, *)
    static func savedPlaylists() -> [ChibiPlaylist] {
        let raw = UserDefaults.standard.array(forKey: playlistsKey) as? [[String: String]] ?? []
        return raw.compactMap { d in
            guard let id = d["id"], let title = d["title"], !title.isEmpty else { return nil }
            return ChibiPlaylist(id: id, title: title)
        }
    }
}

@objc(ChibiVoicePlugin)
class ChibiVoicePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ChibiVoicePlugin"
    let jsName = "ChibiVoice"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setPlaylists", returnType: CAPPluginReturnPromise)
    ]

    override func load() {
        ChibiVoiceHub.plugin = self
        let waiting = ChibiVoiceHub.pending
        ChibiVoiceHub.pending = []
        for cmd in waiting { notifyListeners("command", data: cmd, retainUntilConsumed: true) }
    }

    @objc func setPlaylists(_ call: CAPPluginCall) {
        let items = (call.getArray("items") ?? []).compactMap { $0 as? [String: Any] }.compactMap { d -> [String: String]? in
            guard let id = d["id"] as? String, let title = d["title"] as? String else { return nil }
            return ["id": id, "title": title]
        }
        UserDefaults.standard.set(items, forKey: ChibiVoiceHub.playlistsKey)
        if #available(iOS 16.0, *) { ChibiShortcuts.updateAppShortcutParameters() }
        call.resolve()
    }
}

/* ---------- playlists Siri can name ---------- */
@available(iOS 16.0, *)
struct ChibiPlaylist: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Playlist"
    static var defaultQuery = ChibiPlaylistQuery()
    var id: String
    var title: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

@available(iOS 16.0, *)
struct ChibiPlaylistQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [ChibiPlaylist] {
        ChibiVoiceHub.savedPlaylists().filter { identifiers.contains($0.id) }
    }
    func suggestedEntities() async throws -> [ChibiPlaylist] { ChibiVoiceHub.savedPlaylists() }
    func entities(matching string: String) async throws -> [ChibiPlaylist] {
        ChibiVoiceHub.savedPlaylists().filter { $0.title.localizedCaseInsensitiveContains(string) }
    }
}

/* ---------- commands ---------- */
@available(iOS 16.0, *)
struct ShuffleAllIntent: AppIntent {
    static var title: LocalizedStringResource = "Shuffle all music"
    static var description = IntentDescription("Shuffles all your music in Chibimonk.")
    static var openAppWhenRun = true
    func perform() async throws -> some IntentResult {
        ChibiVoiceHub.send(["action": "shuffle"])
        return .result()
    }
}

@available(iOS 16.0, *)
struct PlayMusicIntent: AppIntent {
    static var title: LocalizedStringResource = "Play music"
    static var description = IntentDescription("Carries on playing, or shuffles all your music if nothing is playing.")
    static var openAppWhenRun = true
    func perform() async throws -> some IntentResult {
        ChibiVoiceHub.send(["action": "play"])
        return .result()
    }
}

@available(iOS 16.0, *)
struct PlayPlaylistIntent: AppIntent {
    static var title: LocalizedStringResource = "Play a playlist"
    static var description = IntentDescription("Plays one of your Plex playlists, shuffled.")
    static var openAppWhenRun = true
    @Parameter(title: "Playlist") var playlist: ChibiPlaylist
    static var parameterSummary: some ParameterSummary { Summary("Play \(\.$playlist)") }
    func perform() async throws -> some IntentResult {
        ChibiVoiceHub.send(["action": "playlist", "id": playlist.id, "title": playlist.title])
        return .result()
    }
}

// Pause and next work without opening the app, since music is already playing.
@available(iOS 16.0, *)
struct PauseMusicIntent: AppIntent {
    static var title: LocalizedStringResource = "Pause music"
    static var description = IntentDescription("Pauses Chibimonk.")
    static var openAppWhenRun = false
    func perform() async throws -> some IntentResult {
        ChibiVoiceHub.send(["action": "pause"])
        return .result()
    }
}

@available(iOS 16.0, *)
struct NextSongIntent: AppIntent {
    static var title: LocalizedStringResource = "Next song"
    static var description = IntentDescription("Skips to the next song in Chibimonk.")
    static var openAppWhenRun = false
    func perform() async throws -> some IntentResult {
        ChibiVoiceHub.send(["action": "next"])
        return .result()
    }
}

/* ---------- ready-made Siri phrases (no setup needed; also shown in the Shortcuts app) ---------- */
@available(iOS 16.0, *)
struct ChibiShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ShuffleAllIntent(), phrases: [
            "Shuffle \(.applicationName)",
            "Shuffle all in \(.applicationName)",
            "Shuffle my music in \(.applicationName)",
            "Shuffle everything in \(.applicationName)"
        ], shortTitle: "Shuffle all", systemImageName: "shuffle")
        AppShortcut(intent: PlayMusicIntent(), phrases: [
            "Play \(.applicationName)",
            "Play music in \(.applicationName)",
            "Play music on \(.applicationName)",
            "Resume \(.applicationName)"
        ], shortTitle: "Play", systemImageName: "play.fill")
        AppShortcut(intent: PlayPlaylistIntent(), phrases: [
            "Play \(\.$playlist) in \(.applicationName)",
            "Play \(\.$playlist) on \(.applicationName)",
            "Play my \(\.$playlist) playlist in \(.applicationName)",
            "Shuffle \(\.$playlist) in \(.applicationName)"
        ], shortTitle: "Play playlist", systemImageName: "music.note.list")
        AppShortcut(intent: PauseMusicIntent(), phrases: [
            "Pause \(.applicationName)",
            "Stop \(.applicationName)",
            "Pause music in \(.applicationName)"
        ], shortTitle: "Pause", systemImageName: "pause.fill")
        AppShortcut(intent: NextSongIntent(), phrases: [
            "Skip song in \(.applicationName)",
            "Next song in \(.applicationName)",
            "Skip \(.applicationName)"
        ], shortTitle: "Next song", systemImageName: "forward.fill")
    }
}

// Registers the plugin with the web view.
class ChibiViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ChibiVoicePlugin())
    }
}

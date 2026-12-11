// Pure decisions: probe facts in, a light out. No I/O here, so --selftest can feed canned inputs (SelfTest.cs).
// C# 5 only (csc 4.8): no $"", no ?., no => members, no nameof, no out var.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace MtgCompanion
{
    public enum Light { Grey, Busy, Green, Amber, Red }

    // One light's answer: colour, a plain sentence, at most one fix button, and an action the step runner may take.
    public class Verdict
    {
        public Light Light;
        public string Text;
        public string Fix;       // a Fixes.* id, or null
        public string FixLabel;
        public string Action;    // what the step should do next (Actions.*), or null
        public string Hint;      // longer help for the hint box (addresses, TTS menu path), or null

        public Verdict(Light light, string text) { Light = light; Text = text; }
        public Verdict WithFix(string id, string label) { Fix = id; FixLabel = label; return this; }
        public Verdict WithAction(string a) { Action = a; return this; }
        public Verdict WithHint(string h) { Hint = h; return this; }
        public override string ToString() { return Light + ": " + Text + (Fix != null ? " [" + FixLabel + "]" : "") + (Action != null ? " {" + Action + "}" : ""); }
    }

    public static class Fixes
    {
        public const string Retry = "retry";             // run the start sequence again from this step
        public const string DockerStart = "docker-start";
        public const string ImagesLoad = "images-load";
        public const string StackRestart = "stack-restart";
        public const string BridgeRestart = "bridge-restart";
        public const string BridgeStart = "bridge-start";   // only when nothing runs: never locked
        public const string TtsOpen = "tts-open";
        public const string ShowProgram = "show-program";

        // the fixes that restart or change the engine: locked while a game is on (or can't tell)
        public static bool LocksDuringGame(string fix)
        {
            return fix == ImagesLoad || fix == StackRestart || fix == BridgeRestart;
        }
    }

    public static class Actions
    {
        public const string StartDesktop = "start-desktop";
        public const string Wait = "wait";
        public const string Load = "load";
        public const string StartBridge = "start-bridge";
    }

    // ───────────────────────────── where the app runs from ─────────────────────────────

    public enum Mode { None, Friend, Home }

    // Every path the app uses, for one of the two layouts.
    //   friend: the package folder (version.json beside the exe), bundled node, compose project "mtg-table"
    //   home:   the repo (bridge\bridge.js and Start MTG.bat), node on PATH, compose project "stack" (the folder name)
    public class Layout
    {
        public Mode Mode;
        public string Home;
        public string VersionFile, ComposeFile, Project, NodeExe, BridgeJs, LogsDir, CompanionLog, BridgeLog;
        public string ImagesTar, TableJson, TablePng, DeployedFile, EnvFile, ServerFile;
        public string[] ResumeFiles;

        public bool Friend { get { return Mode == Mode.Friend; } }

        public static Layout Make(Mode mode, string home)
        {
            var l = new Layout();
            l.Mode = mode;
            l.Home = home;
            l.ComposeFile = Path.Combine(home, "stack", "compose.yml");
            l.BridgeJs = Path.Combine(home, "bridge", "bridge.js");
            l.EnvFile = Path.Combine(home, "stack", ".env");
            l.ServerFile = Path.Combine(home, OwnServer.File); // (own server: where the engine runs, when not on this PC)
            if (mode == Mode.Friend)
            {
                l.VersionFile = Path.Combine(home, "version.json");
                l.Project = "mtg-table";
                l.NodeExe = Path.Combine(home, "runtime", "node", "node.exe");
                l.LogsDir = Path.Combine(home, "logs");
                l.BridgeLog = Path.Combine(l.LogsDir, "bridge.log");
                l.TableJson = Path.Combine(home, "table", "MTG Table.json");
                l.TablePng = Path.Combine(home, "table", "MTG Table.png");
                l.ImagesTar = null; // FindImagesTar fills it
                l.DeployedFile = Path.Combine(home, "stack", "deployed.json");
                // (the app starts the bridge with MTG_LOG_DIR=logs, so its resume file is logs\bridge-game.json; tmp\ is
                // where a bridge started by hand with MTG_HOME alone keeps it, so a game of that one locks too)
                l.ResumeFiles = new[] { Path.Combine(home, "tmp", "bridge-game.json"), Path.Combine(l.LogsDir, "bridge-game.json") };
            }
            else
            {
                l.Project = "stack";
                l.NodeExe = "node";
                l.LogsDir = Path.Combine(home, "tmp");
                l.BridgeLog = Path.Combine(l.LogsDir, "bridge-live.log");
                l.DeployedFile = Path.Combine(home, "stack", "deployed.json");
                l.ResumeFiles = new[] { Path.Combine(home, "tmp", "bridge-game.json") };
            }
            l.CompanionLog = Path.Combine(l.LogsDir, "companion.log");
            return l;
        }
    }

    public static class Logic
    {
        public const string DockerUrl = "https://www.docker.com/products/docker-desktop/";
        public const string RelayImage = "mtg-relay:exile", NodeImage = "mtg-forge-node:exile";
        public const string Room = "tts-commander";

        // The exe of a running companion that isn't this one: another folder, an older download (2026-11-19: a friend's first
        // copy kept running, and the new one only showed the old window). null: none, or only this exe's own processes.
        public static string OtherCompanion(string ourExe, IEnumerable<string> running)
        {
            foreach (var p in running)
                if (!string.IsNullOrEmpty(p) && !string.Equals(Path.GetFullPath(p), Path.GetFullPath(ourExe), StringComparison.OrdinalIgnoreCase)) return p;
            return null;
        }
        public static string OtherCompanionText(string other, string ours)
        {
            return "Another MTG Companion is already running, from a different folder:\r\n" + Path.GetDirectoryName(other)
                + "\r\n\r\nThis one is in:\r\n" + Path.GetDirectoryName(ours)
                + "\r\n\r\nClose the other one and use this one?\r\nYes: close it now (and its bridge). No: show the other one.";
        }

        public const string DefaultSaveName = "MTG Table (rules engine)";

        // Friend mode when version.json sits beside the exe; home mode when the exe is inside the repo (built to
        // companion\bin, so look up to 4 folders up for bridge\bridge.js + Start MTG.bat).
        public static Layout DetectLayout(string exeDir, Func<string, bool> fileExists, string overrideHome)
        {
            if (!string.IsNullOrEmpty(overrideHome))
            {
                if (fileExists(Path.Combine(overrideHome, "version.json"))) return Layout.Make(Mode.Friend, overrideHome);
                if (IsRepo(overrideHome, fileExists)) return Layout.Make(Mode.Home, overrideHome);
                return null;
            }
            if (fileExists(Path.Combine(exeDir, "version.json"))) return Layout.Make(Mode.Friend, exeDir);
            string dir = exeDir;
            for (int i = 0; i < 5 && !string.IsNullOrEmpty(dir); i++)
            {
                if (IsRepo(dir, fileExists)) return Layout.Make(Mode.Home, dir);
                dir = Path.GetDirectoryName(dir);
            }
            return null;
        }

        static bool IsRepo(string dir, Func<string, bool> fileExists)
        {
            return fileExists(Path.Combine(dir, "bridge", "bridge.js")) && fileExists(Path.Combine(dir, "Start MTG.bat"));
        }

        // images\mtg-images.tar, else .tar.gz, else any .tar* in images\
        public static string FindImagesTar(string home, Func<string, bool> fileExists, Func<string, string[]> listDir)
        {
            string dir = Path.Combine(home, "images");
            foreach (var n in new[] { "mtg-images.tar", "mtg-images.tar.gz", "mtg-images.tgz" })
                if (fileExists(Path.Combine(dir, n))) return Path.Combine(dir, n);
            foreach (var f in listDir(dir))
                if (Path.GetFileName(f).ToLowerInvariant().Contains(".tar")) return f;
            return null;
        }

        // ───────────────────────────── the start sequence ─────────────────────────────

        // DoStack's wait for the engine (each of its two waits). A cold Forge room took 2 min 15 s to open on 2 WSL
        // cores on 2026-11-10, one second after the old 2-minute wait ended.
        public const int StackWaitSeconds = 300;

        public static string StackTimedOut(string why)
        {
            return "The engine didn't get ready within " + (StackWaitSeconds / 60) + " minutes: " + why;
        }

        // The step a start-sequence run begins at: the requested step, but never past the first step not yet done.
        // So a button for a later step never skips the step the sequence stopped at, or the steps between: on the
        // 2026-11-10 fresh install the engine timed out at step 3, Start the bridge ran steps 5-6, and the table save
        // (step 4) was never installed. The stopped step runs again unless it has turned green since.
        // stoppedAt: the first step the last run didn't finish (a red stop, or a press interrupted it there, as when
        // Start the bridge is pressed again during the engine wait); 0: none, the requested step as it is.
        public static int StartFrom(int requested, int stoppedAt, bool stoppedNowGreen)
        {
            if (stoppedAt <= 0) return requested;
            return Math.Min(requested, stoppedNowGreen ? stoppedAt + 1 : stoppedAt);
        }

        // The step to carry on from once the step the sequence stopped at has turned green by itself (the engine got
        // ready after the wait, Docker Desktop was started by hand, the bridge came up); 0: nothing to do. The watcher
        // re-reads steps 1, 2 (every 5 minutes), 3, 5 and 6, never the table save (step 4): a save stop waits for
        // Try again. Step 6 stops only while the app quits (DoTts otherwise goes on), so 7 is only the arithmetic: a
        // run from 7 runs no step.
        public static int ResumeAfterStop(int stoppedAt, bool stoppedNowGreen, bool observe)
        {
            return stoppedAt > 0 && stoppedNowGreen && !observe ? stoppedAt + 1 : 0;
        }

        // ───────────────────────────── game lock ─────────────────────────────

        public static Game DecideGame(HttpResult state, double? resumeAgeSec)
        {
            bool fresh = resumeAgeSec.HasValue && resumeAgeSec.Value > -60 && resumeAgeSec.Value < 60;
            if (state.Kind == HttpKind.Ok && state.Status == 200)
            {
                object o = J.Parse(state.Body);
                if (!(o is Dictionary<string, object>))
                    return fresh ? Game.On("A game is on (the bridge's answer couldn't be read).", 0)
                                 : Game.CantTell("The bridge's answer couldn't be read.");
                bool started = J.Bool(o, "started");
                object[] seats = J.Arr(o, "seats");
                int turn = 0;
                if (seats != null) foreach (var s in seats) turn = Math.Max(turn, J.Int(s, "turn"));
                if (started) return Game.On("Game on: turn " + turn + ", " + PlayersText(o, seats) + ".", turn);
                if (seats != null)
                    return Game.On("A game is set up or just finished. Restarts unlock after it is cleared: type \"mtg reset\" in TTS chat.", turn);
                if (fresh) return Game.On("The bridge just restarted and is bringing a game back.", 0);
                return Game.None("No game.");
            }
            if (state.Kind == HttpKind.Refused)
                return fresh ? Game.On("A game was on a moment ago and the bridge stopped; it restarts by itself.", 0)
                             : Game.None("No game (the bridge isn't running).");
            return fresh ? Game.On("A game is on (the bridge is slow to answer).", 0)
                         : Game.CantTell("Can't tell whether a game is on: the bridge didn't answer (" + (state.Error ?? state.Kind.ToString()) + ").");
        }

        // Who plays, for the game banner: "3 players (2 AI)". /state's "players" and "ai" count everyone and the AI seats
        // ("seats" is only the people at the table: live check 2026-11-11 read "1 seats." for one person and two AI); a
        // bridge from before them gives only the people's seats.
        public static string PlayersText(object state, object[] seats)
        {
            int people = seats == null ? 0 : seats.Length;
            int players = J.Has(state, "players") ? J.Int(state, "players") : people;
            int ai = J.Int(state, "ai");
            return players + (players == 1 ? " player" : " players") + (ai > 0 ? " (" + ai + " AI)" : "");
        }

        // /state as the game lock reads it. When /state gave no usable answer (a timeout, an error, not HTTP 200) and the
        // programs on port 48787 are all known not to be a bridge (not node, or a node whose command line was read and
        // isn't bridge.js; every listener, IPv4 and IPv6), no bridge runs, so it counts as refused: "the bridge isn't
        // running" (a fresh resume file still locks). Without this, a program holding the port (break-it test
        // 2026-11-13) locked Restart engine as "can't tell" for as long as it ran. held: the 48787 listeners, read only
        // when needed; a read that throws leaves the answer as it was.
        public static HttpResult StateForLock(HttpResult state, Func<IList<Listener>> held)
        {
            if (state.Kind == HttpKind.Refused || (state.Kind == HttpKind.Ok && state.Status == 200 && J.Parse(state.Body) is Dictionary<string, object>)) return state;
            List<Listener> on;
            try { on = (held() ?? new List<Listener>()).Where(x => x != null && x.Port == 48787).ToList(); }
            catch { return state; }
            if (on.Count == 0) return state;
            foreach (var l in on)
            {
                bool isNode = string.Equals(l.Name, "node", StringComparison.OrdinalIgnoreCase) || string.Equals(l.Name, "node.exe", StringComparison.OrdinalIgnoreCase);
                if (string.IsNullOrEmpty(l.Name) || (isNode && (string.IsNullOrEmpty(l.CommandLine) || IsBridgeCommandLine(l.CommandLine)))) return state; // (could be a bridge: can't tell)
            }
            return new HttpResult { Kind = HttpKind.Refused, Error = "port 48787 held by " + on[0].Name };
        }

        public static bool Locked(Game g) { return g == null || g.Kind != GameKind.None; }

        public static string LockText(Game g)
        {
            return g != null && g.Kind == GameKind.CantTell
                ? "Locked: can't tell whether a game is on. Try again in a minute."
                : "Locked: a game is on. Do this after the game.";
        }

        // the Restart engine menu item's label: what locks it, in a few words
        public static string RestartLabel(Game g)
        {
            if (!Locked(g)) return "Restart engine";
            return g != null && g.Kind == GameKind.CantTell ? "Restart engine (locked: can't tell)" : "Restart engine (locked: game on)";
        }

        // ───────────────────────────── 1. Docker ─────────────────────────────

        // Why Docker Desktop may never start on a fresh PC. Not detected (Windows reports these features to
        // administrators only, and Docker words its own message differently from version to version), so said here.
        public const string VmpHint = "If Docker Desktop never gets going, or says WSL or virtualization isn't available:\r\n- Windows' Virtual Machine Platform may be off. Install Docker Desktop again choosing \"All-users installation\" (it turns the feature on), or run  wsl --install  in an administrator PowerShell and restart the PC. Then start Docker Desktop once and sign out of Windows and back in.\r\n- If Docker says virtualization is off: turn on SVM (AMD) or Intel VT-x (Intel) in the PC's BIOS/UEFI settings.";

        public static Verdict DecideDocker(DockerFacts f)
        {
            if (f.Answers)
            {
                if (string.Equals(f.OsType, "windows", StringComparison.OrdinalIgnoreCase))
                    return new Verdict(Light.Red, "Docker is set to Windows containers. Right-click the Docker icon by the clock, choose \"Switch to Linux containers\", then press Try again.")
                        .WithFix(Fixes.Retry, "Try again");
                return new Verdict(Light.Green, "Running" + (f.Version != null ? " (Docker " + f.Version + (f.Cpus > 0 ? ", " + f.Cpus + " CPUs" : "") + ")" : "") + ".");
            }
            if (!f.CliFound && !f.DesktopFound)
                return new Verdict(Light.Red, "Install Docker Desktop, then press Try again. Get it from " + DockerUrl)
                    .WithFix(Fixes.Retry, "Try again")
                    .WithHint("Docker Desktop isn't installed on this PC.\r\nDownload it yourself from:\r\n    " + DockerUrl + "\r\nInstall it (choose \"All-users installation\"), start it once, accept its agreement, then press Try again.\r\n\r\n" + VmpHint);
            // (running, but the pipe refuses this account: waiting would only say "starting" for 3 minutes)
            if (f.AccessDenied)
                return new Verdict(Light.Red, "Docker Desktop is running, but Windows doesn't let this account use it yet. After installing Docker Desktop, sign out of Windows and back in (or restart the PC), then press Try again.")
                    .WithFix(Fixes.Retry, "Try again");
            if (!f.DesktopFound)
                return new Verdict(Light.Red, "Docker isn't answering and Docker Desktop.exe wasn't found. Start Docker yourself, then press Try again.")
                    .WithFix(Fixes.Retry, "Try again");
            if (f.Waiting)
            {
                if (f.WaitedSec >= 180)
                    return new Verdict(Light.Red, "Docker Desktop didn't answer within 3 minutes. Open its window and finish anything it asks (agreement, sign-in, a WSL update or a restart), then press the button.")
                        .WithFix(Fixes.DockerStart, "Start Docker Desktop").WithHint(VmpHint);
                return new Verdict(Light.Busy, "Docker Desktop is starting (" + (int)f.WaitedSec + " s). If it opens a window asking for something, answer it.").WithAction(Actions.Wait);
            }
            if (f.DesktopRunning)
                return new Verdict(Light.Busy, "Docker Desktop is starting.").WithAction(Actions.Wait);
            return new Verdict(Light.Busy, "Starting Docker Desktop.").WithAction(Actions.StartDesktop);
        }

        // ───────────────────────────── 2. Engine images ─────────────────────────────

        // ids are compared without "sha256:", and a short id matches a long one it starts (12 hex at least)
        public static bool SameId(string a, string b)
        {
            if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
            a = a.Trim().ToLowerInvariant(); b = b.Trim().ToLowerInvariant();
            if (a.StartsWith("sha256:")) a = a.Substring(7);
            if (b.StartsWith("sha256:")) b = b.Substring(7);
            if (a.Length < 12 || b.Length < 12) return a == b;
            return a.StartsWith(b) || b.StartsWith(a);
        }

        // The package's stack\deployed.json after a load: the bridge checks the running containers against its node and
        // relay (or nodeConfig / relayConfig, the classic store's ids). When this Docker gave the images yet another id,
        // that id becomes node / relay and the package's goes to nodePackage / relayPackage. null: nothing to change.
        public static Dictionary<string, object> DeployedAfterLoad(object deployed, string relay, string node)
        {
            var d = deployed as Dictionary<string, object>;
            if (d == null || string.IsNullOrEmpty(relay) || string.IsNullOrEmpty(node)) return null;
            var next = new Dictionary<string, object>(d);
            bool changed = false;
            foreach (var kv in new[] { new KeyValuePair<string, string>("relay", relay), new KeyValuePair<string, string>("node", node) })
            {
                string k = kv.Key, id = kv.Value;
                if (J.Str(d, k) == id || J.Str(d, k + "Config") == id) continue; // (the bridge compares exactly)
                if (!next.ContainsKey(k + "Package")) next[k + "Package"] = J.Str(d, k);
                next[k] = id;
                changed = true;
            }
            return changed ? next : null;
        }

        public static string ShortId(string id)
        {
            if (string.IsNullOrEmpty(id)) return "none";
            if (id.StartsWith("sha256:")) id = id.Substring(7);
            return id.Length > 8 ? id.Substring(0, 8) : id;
        }

        public static Verdict DecideImages(ImageFacts f)
        {
            bool relayOk = f.RelayId != null && (f.WantRelay == null || SameId(f.RelayId, f.WantRelay));
            bool nodeOk = f.NodeId != null && (f.WantNode == null || SameId(f.NodeId, f.WantNode));
            string ids = "relay " + ShortId(f.RelayId) + ", engine " + ShortId(f.NodeId);
            if (!f.Friend)
            {
                if (f.RelayId == null || f.NodeId == null)
                    return new Verdict(Light.Red, "No engine images. This looks like the source code (GitHub's green Code button): get the MTG-Table zip from the Releases page instead. Hosts building from source, in Git Bash: bash engine/build-images.sh (about 20 minutes), then Try again.")
                        .WithFix(Fixes.Retry, "Try again");
                if (!relayOk || !nodeOk)
                    return new Verdict(Light.Amber, "Present (" + ids + "), but not the images in stack\\deployed.json (node tools/deploy.js).");
                return new Verdict(Light.Green, "Present (" + ids + ").");
            }
            if (relayOk && nodeOk) return new Verdict(Light.Green, "Ready (" + ids + ").");
            bool bothThere = f.RelayId != null && f.NodeId != null;
            if (f.LoadedAlready)
            {
                if (bothThere)
                    return new Verdict(Light.Amber, "Loaded, but the image ids differ from this package's version.json (" + ids + "). Games may still work; tell whoever sent the package.");
                return new Verdict(Light.Red, "Loading the engine images didn't work. The log has Docker's message.")
                    .WithFix(Fixes.ImagesLoad, "Load the engine again");
            }
            if (f.TarPath == null)
                return new Verdict(Light.Red, "The engine file (images\\mtg-images.tar) is missing from the package. Unzip the package again, then press Try again.")
                    .WithFix(Fixes.Retry, "Try again");
            if (f.Locked && bothThere)
                return new Verdict(Light.Amber, "This package has a newer engine; it loads after the game.");
            return new Verdict(Light.Busy, (bothThere ? "Updating" : "Loading") + " the engine images (first run: a few minutes).").WithAction(Actions.Load);
        }

        // ───────────────────────────── 3. Engine stack ─────────────────────────────

        public static Verdict DecideStack(ContainerInfo relay, ContainerInfo room, LoginResult login, Game game, bool friend = false)
        {
            if (relay == null || !relay.Exists)
                return new Verdict(Light.Red, "The engine isn't running (no relay container).").WithFix(Fixes.StackRestart, "Start the engine");
            if (relay.State != "running")
                return new Verdict(Light.Red, "The engine's relay is " + relay.State + ".").WithFix(Fixes.StackRestart, "Start the engine");
            if (room == null || !room.Exists || room.State != "running")
                return new Verdict(Light.Red, "The Forge room container isn't running.").WithFix(Fixes.StackRestart, "Start the engine");
            if (relay.Health == "starting") return new Verdict(Light.Busy, "The relay is starting.");
            if (relay.Health == "unhealthy")
                return new Verdict(Light.Red, "The relay's own health check fails.").WithFix(Fixes.StackRestart, "Restart relay and room");
            if (login == null || login.Kind == LoginKind.Skipped)
                return new Verdict(Light.Green, "Running" + (Locked(game) ? " (not probed during a game)" : "") + ".");
            switch (login.Kind)
            {
                case LoginKind.AuthFailed:
                    return new Verdict(Light.Red, "The relay refused the key (" + (login.Detail ?? "no reason") + "). " + (friend
                        ? "A MANABREW_SERVER_KEY setting on this PC (a Windows environment variable, or a stack\\.env file in this folder) gives the engine another key: remove it, press Stop everything, then start again."
                        : "Check MANABREW_SERVER_KEY in stack\\.env."))
                        .WithFix(Fixes.Retry, "Try again");
                case LoginKind.Ok:
                    if (!login.RoomFound) return new Verdict(Light.Busy, "The relay works; the Forge room isn't open yet.");
                    if (login.RoomStatus == "Lobby")
                        return new Verdict(Light.Green, "Ready: room " + Room + " is open (login " + login.Ms + " ms).");
                    if (Locked(game)) return new Verdict(Light.Green, "Ready: room " + Room + " is in a game.");
                    return new Verdict(Light.Red, "The room is busy with an earlier game, so a new start would be refused.")
                        .WithFix(Fixes.StackRestart, "Restart relay and room");
                default:
                    return new Verdict(Light.Red, "The relay is up, but this PC can't log in to it (" + login.Kind.ToString().ToLowerInvariant() + "), so games would fail at setup. This happens after Docker or WSL restarts.")
                        .WithFix(Fixes.StackRestart, "Restart relay and room");
            }
        }

        // A login that says the relay won't let this PC in although it runs healthy: the stale 127.0.0.1:9443 forward after
        // `wsl --shutdown` or a Docker restart (not a wrong key, not a probe that wasn't made)
        public static bool LoginBroken(LoginKind k) { return k != LoginKind.Ok && k != LoginKind.AuthFailed && k != LoginKind.Skipped; }

        // The watcher restarts relay and room by itself (as the start sequence's engine wait does): two fresh logins in
        // a row broken on a healthy relay, no game (Locked), not observing, and none of its own restarts in the last 10
        // minutes. Before, a `wsl --shutdown` left the light red until someone pressed the button (break-it test
        // 2026-11-13).
        public static bool HealRelayNow(int brokenLogins, bool locked, bool observe, double minutesSinceLastHeal)
        {
            return brokenLogins >= 2 && !locked && !observe && minutesSinceLastHeal >= 10;
        }

        // The first folder of the package the bridge can't write (its logs, resume file and picture cache), in words, or
        // null. tryWrite: dir -> null when writable, else the error.
        public static string WriteProblem(IList<string> dirs, Func<string, string> tryWrite)
        {
            foreach (var d in dirs)
            {
                var err = tryWrite(d);
                if (err != null)
                    return "This folder can't be written to (" + d + ": " + err + "). The bridge keeps its logs and card pictures here. Move the whole folder somewhere you can write, such as C:\\Games\\MTG-Table (not Program Files or a read-only folder), and start MTG Companion.exe from there.";
            }
            return null;
        }

        // `docker compose` output that names a port another program holds
        public static string ComposeFailure(string output, bool friend = false)
        {
            if (output == null) return "Docker compose failed.";
            if (output.IndexOf("port is already allocated", StringComparison.OrdinalIgnoreCase) >= 0 || output.IndexOf("address already in use", StringComparison.OrdinalIgnoreCase) >= 0
                || output.IndexOf("Only one usage of each socket address", StringComparison.OrdinalIgnoreCase) >= 0)
                return friend
                    ? "Port 9443 is taken, most likely by another copy of the MTG engine (an older copy of this folder, or a developer's setup). Stop that one first (Stop everything in its MTG Companion), then press the button."
                    : "Port 9443 is taken, most likely by another copy of the MTG engine (e.g. the repo's \"stack\" containers). Stop that one first (Stop MTG.bat, or docker compose -p stack stop), then press the button.";
            if (output.IndexOf("pull access denied", StringComparison.OrdinalIgnoreCase) >= 0 || output.IndexOf("No such image", StringComparison.OrdinalIgnoreCase) >= 0)
                return "Docker can't find the engine images. Press Try again on the Engine images row.";
            string last = output.Trim().Split('\n').Select(s => s.Trim()).Where(s => s.Length > 0).LastOrDefault();
            return "Docker compose failed: " + (last ?? "no message") + ".";
        }

        // ───────────────────────────── 4. Table save ─────────────────────────────

        public static readonly Regex SaveName = new Regex(@"^TS_Save_(\d+)\.(json|png)$", RegexOptions.IgnoreCase);

        // What to do with the table save. Never writes over a file the app didn't install:
        //   - the file state.json says we installed: update it only when the package's save hash changed;
        //   - else a save byte-identical to ours: adopt it (no write);
        //   - else a new TS_Save_N.json with N past every number in use (.json or .png).
        public static SavePlan PlanSave(IList<SaveEntry> existing, InstallState st, string wantHash, string ourHash, long ourSize, Func<string, string> hashOf)
        {
            if (wantHash == null) wantHash = ourHash;
            var names = new HashSet<string>(existing.Select(e => e.Name), StringComparer.OrdinalIgnoreCase);
            if (st != null && !string.IsNullOrEmpty(st.SaveFile) && SaveName.IsMatch(st.SaveFile) && st.SaveFile.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
            {
                if (names.Contains(st.SaveFile))
                {
                    if (st.SaveHash == wantHash) return new SavePlan(SaveKind.Skip, st.SaveFile, "Installed as " + st.SaveFile + " (up to date).");
                    // overwritten only while it is still the file we put there: one the player saved over (decks on the
                    // table, a game) is theirs now, so the new table goes to a new number beside it
                    if (hashOf(st.SaveFile) == st.SaveHash)
                        return new SavePlan(SaveKind.Update, st.SaveFile, "Updating " + st.SaveFile + " to this package's table.");
                }
                // gone (the player deleted it): put it back under the same name, which is free
                else return new SavePlan(SaveKind.Install, st.SaveFile, "Installing the table again as " + st.SaveFile + ".");
            }
            foreach (var e in existing)
            {
                if (!e.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase) || !SaveName.IsMatch(e.Name) || e.Size != ourSize) continue;
                if (hashOf(e.Name) == ourHash) return new SavePlan(SaveKind.Adopt, e.Name, "Already installed as " + e.Name + ".");
            }
            int max = 0;
            foreach (var n in names)
            {
                var m = SaveName.Match(n);
                if (m.Success) { int k; if (int.TryParse(m.Groups[1].Value, out k)) max = Math.Max(max, k); }
            }
            string file = "TS_Save_" + (max + 1) + ".json";
            return new SavePlan(SaveKind.Install, file, "Installing the table as " + file + ".");
        }

        // ── the table comes from the host's own Workshop copy (the package ships our patcher, table\make-table.js, never
        // the Workshop table: Steam lets a subscriber use a Workshop item, not hand out copies)

        public const string TableWorkshopId = "2296042369";   // the 4-player table
        public const string SixWorkshopId = "2293586471";     // the 6-player table (optional, once its profile exists)
        public static string WorkshopUrl(string id) { return "https://steamcommunity.com/sharedfiles/filedetails/?id=" + id; }

        // Where TTS keeps a downloaded Workshop table: Mods\Workshop beside Saves (TTS's "Documents" mod location, the
        // default), else in the game's own folder (its "Game Data" location) in Steam's library
        public static List<string> WorkshopCandidates(string savesDir, string steamPath, string id)
        {
            var list = new List<string>();
            var tts = Path.GetDirectoryName(savesDir ?? "");
            if (!string.IsNullOrEmpty(tts)) list.Add(Path.Combine(tts, "Mods", "Workshop", id + ".json"));
            if (!string.IsNullOrEmpty(steamPath)) list.Add(Path.Combine(steamPath, "steamapps", "common", "Tabletop Simulator", "Tabletop Simulator_Data", "Mods", "Workshop", id + ".json"));
            return list;
        }

        public static Verdict WorkshopMissing(string url, IEnumerable<string> tried)
        {
            return new Verdict(Light.Red, "Subscribe to the table on the Steam Workshop: " + url + ", start TTS once so it downloads, then press Try again.")
                .WithFix(Fixes.Retry, "Try again")
                .WithHint("This package doesn't include the table: the companion makes it from your own Workshop copy.\r\n1. Open " + url + " (signed in to Steam) and press Subscribe.\r\n2. Start Tabletop Simulator once, up to its main menu, so Steam downloads it.\r\n3. Press Try again.\r\nLooked for it in:\r\n    " + string.Join("\r\n    ", tried ?? new string[0]));
        }

        // `node make-table.js <workshop.json> <out.json>` (tools/make-table.js in the repo)
        public static string MakeTableArgs(string script, string workshop, string outFile)
        {
            return "\"" + script + "\" \"" + workshop + "\" \"" + outFile + "\"";
        }

        // make-table.js prints one JSON line: { ok, stamp, save, workshop } or { ok: false, missing, error }
        public static TableBuild ParseMakeTable(int exit, string output)
        {
            var b = new TableBuild();
            object o = null;
            foreach (var line in (output ?? "").Split('\n').Reverse())
            {
                var t = line.Trim();
                if (t.StartsWith("{")) { o = J.Parse(t); if (o is Dictionary<string, object>) break; o = null; }
            }
            if (o == null) { b.Error = "the patcher said nothing" + (exit != 0 ? " (exit " + exit + ")" : "") + (string.IsNullOrWhiteSpace(output) ? "" : ": " + output.Trim().Split('\n').Last().Trim()); return b; }
            b.Ok = exit == 0 && J.Get(o, "ok") is bool && (bool)J.Get(o, "ok");
            b.Missing = J.Get(o, "missing") is bool && (bool)J.Get(o, "missing");
            b.Stamp = J.Str(o, "stamp"); b.Save = J.Str(o, "save"); b.Workshop = J.Str(o, "workshop");
            b.Error = b.Ok ? null : (J.Str(o, "error") ?? "the patcher failed (exit " + exit + ")");
            return b;
        }

        public static Verdict TableBuildFailed(TableBuild b)
        {
            return new Verdict(Light.Red, "Couldn't make the table from your Workshop copy: " + b.Error)
                .WithFix(Fixes.Retry, "Try again")
                .WithHint("The companion patches your Workshop copy of the table. A patch that doesn't apply means the table's author changed it on the Workshop since this package was made: ask whoever gave you this package for a newer one.");
        }

        // The save step's line once installed: green when the table is the one this package was checked with, amber
        // when the host's Workshop copy made another (its author changed it: it may well work, but it is untested)
        public static Verdict SaveDone(string text, string ourHash, string packageSave, string stamp, string packageTable)
        {
            if (packageSave == null || ourHash == packageSave) return new Verdict(Light.Green, text);
            return new Verdict(Light.Amber, text + " Your Workshop copy of the table isn't the one this package was checked with (the table's author may have changed it): its table is " + (stamp ?? "?") + ", the package's " + (packageTable ?? "?") + ". It may work; if the table misbehaves, ask for a newer package.");
        }

        // The package's stack\deployed.json with the table this host made (the bridge compares the loaded table with
        // it), or null when it already says so. The package's own stays as tablePackage.
        public static Dictionary<string, object> DeployedWithTable(object deployed, string stamp)
        {
            var d = deployed as Dictionary<string, object>;
            if (d == null || string.IsNullOrEmpty(stamp) || J.Str(d, "table") == stamp) return null;
            var next = new Dictionary<string, object>(d);
            if (!next.ContainsKey("tablePackage")) next["tablePackage"] = J.Str(d, "table");
            next["table"] = stamp;
            return next;
        }

        // The save's own name, as TTS lists it
        public static string ReadSaveName(string json)
        {
            if (json == null) return null;
            var m = Regex.Match(json.Length > 4096 ? json.Substring(0, 4096) : json, "\"SaveName\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
            if (!m.Success) return null;
            try { return (string)new JavaScriptSerializer().Deserialize("\"" + m.Groups[1].Value + "\"", typeof(string)); }
            catch { return m.Groups[1].Value; }
        }

        // ───────────────────────────── 5. Bridge ─────────────────────────────

        static readonly Regex BridgeArg = new Regex("(^|[\\s\"\\\\/])bridge\\.js([\"\\s]|$)", RegexOptions.IgnoreCase);

        // a node command line running a file named exactly bridge.js (not echo-bridge.js or a *-bridge.js fake)
        public static bool IsBridgeCommandLine(string cmd) { return cmd != null && BridgeArg.IsMatch(cmd); }

        static string Norm(string p) { return (p ?? "").Replace('/', '\\').ToLowerInvariant(); }

        // The programs holding the bridge's ports. ourBridgeJs: the package's bridge.js (friend mode), or null in home
        // mode, where any bridge.js counts as ours. Returns null when nothing is wrong.
        public static Verdict DecidePorts(IList<Listener> held, string ourBridgeJs, bool friend = false)
        {
            foreach (var l in held)
            {
                if (l.Port != 39998 && l.Port != 48787) continue;
                bool isNode = string.Equals(l.Name, "node", StringComparison.OrdinalIgnoreCase) || string.Equals(l.Name, "node.exe", StringComparison.OrdinalIgnoreCase);
                if (isNode && l.CommandLine == null) continue; // can't tell: /versions decides
                if (isNode && IsBridgeCommandLine(l.CommandLine))
                {
                    if (ourBridgeJs == null || Norm(l.CommandLine).Contains(Norm(ourBridgeJs))) continue;
                    return new Verdict(Light.Red, "Another MTG bridge is already running (process " + l.Pid + ": " + Clip(l.CommandLine, 120) + "). Stop it first ("
                        + (friend ? "Stop everything in the MTG Companion of that other copy" : "in the repo: Stop MTG.bat") + "), then press Try again.")
                        .WithFix(Fixes.Retry, "Try again");
                }
                string who = (l.Name ?? "a program") + (l.Name != null && !l.Name.EndsWith(".exe") ? ".exe" : "");
                return new Verdict(Light.Red, who + " (process " + l.Pid + ") is using port " + l.Port + ", which the bridge needs. This is usually the Tabletop Simulator extension in VS Code or Atom: close that program, then press Try again.")
                    .WithFix(Fixes.ShowProgram, "Show the program");
            }
            return null;
        }

        public static Verdict DecideBridge(HttpResult versions, Verdict portProblem, bool bridgeProcess, string wantBridge, bool friend)
        {
            if (portProblem != null) return portProblem;
            if (versions.Kind == HttpKind.Ok && versions.Status == 200)
            {
                string now = J.Str(J.Get(J.Parse(versions.Body), "now"), "bridge");
                if (wantBridge != null && now != null && now != wantBridge)
                    return new Verdict(Light.Amber, "Running, but it isn't " + (friend ? "this package's" : "the deployed") + " bridge (" + now + ", expected " + wantBridge + "). Restart it between games.")
                        .WithFix(Fixes.BridgeRestart, "Restart the bridge");
                return new Verdict(Light.Green, "Running (bridge " + (now ?? "?") + ").");
            }
            if (versions.Kind == HttpKind.Refused)
            {
                if (bridgeProcess) return new Verdict(Light.Busy, "The bridge is starting.").WithAction(Actions.Wait);
                return new Verdict(Light.Busy, "Starting the bridge.").WithAction(Actions.StartBridge);
            }
            if (versions.Kind == HttpKind.Ok)
                return new Verdict(Light.Amber, "The bridge answered with an error (HTTP " + versions.Status + "), not its version list. Restarting it usually clears that.")
                    .WithFix(Fixes.BridgeRestart, "Restart the bridge");
            return new Verdict(Light.Amber, "The bridge runs but didn't answer in time (" + (versions.Error ?? versions.Kind.ToString()) + "). It may be busy.")
                .WithFix(Fixes.BridgeRestart, "Restart the bridge");
        }

        // ───────────────────────────── 6. TTS ─────────────────────────────

        public static string TtsHowTo(string saveName)
        {
            return "In TTS: Create → Singleplayer (or Multiplayer) → Games → Save & Load → " + (saveName ?? DefaultSaveName);
        }

        public static Verdict DecideTts(TtsFacts f)
        {
            string how = TtsHowTo(f.SaveName);
            if (!f.Running)
            {
                if (!f.SteamFound)
                    return new Verdict(Light.Amber, "Steam wasn't found. Install Steam and Tabletop Simulator, then press Open TTS.").WithFix(Fixes.TtsOpen, "Open TTS");
                return new Verdict(Light.Amber, "Tabletop Simulator isn't running.").WithFix(Fixes.TtsOpen, "Open TTS").WithHint(how);
            }
            if (!f.VersionsOk) return new Verdict(Light.Amber, "TTS is running. The table can be checked once the bridge runs.").WithHint(how);
            if (!f.TableHeard) return new Verdict(Light.Amber, "TTS is running. Load the table: " + how + ".").WithHint(how);
            // (the stamp the bridge holds is the last table it heard: from an earlier TTS when this one started after it,
            // as a relaunched TTS on its main menu was shown "Connected", live check 2026-11-11. 5 s for the two clocks'
            // reading times.)
            if (f.TableHeardAgoSec.HasValue && f.TtsUpSec.HasValue && f.TableHeardAgoSec.Value > f.TtsUpSec.Value + 5)
                return new Verdict(Light.Amber, "TTS is running, the table isn't loaded in it yet. Load the table: " + how + ".").WithHint(how);
            if (f.Table == null) return new Verdict(Light.Red, "Old table loaded (it has no version): load " + (f.SaveName ?? DefaultSaveName) + " again.").WithHint(how);
            if (f.Table == "dev") return new Verdict(Light.Amber, "Connected; the table was built from source, not deployed.");
            if (f.WantTable != null && f.Table != f.WantTable)
                return new Verdict(Light.Red, "Old table loaded (" + f.Table + ", this " + (f.Home ? "deploy" : "package") + " has " + f.WantTable + "): load " + (f.SaveName ?? DefaultSaveName) + " again.").WithHint(how);
            return new Verdict(Light.Green, "Connected: table " + f.Table + " is loaded.");
        }

        // ───────────────────────────── WSL limits (optional button) ─────────────────────────────

        // The cores the Docker limit buttons offer (the user, 2026-11-20: 2 kept TTS safe; 3 and 4 speed up a big board)
        public static readonly int[] WslCoreChoices = { 2, 3, 4 };

        // processors= in the [wsl2] section, or null (no file, no section, no line, not a number)
        public static int? WslProcessors(string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            bool inWsl2 = false;
            foreach (var raw in text.Replace("\r\n", "\n").Split('\n'))
            {
                var l = raw.Trim();
                if (l.StartsWith("[")) { inWsl2 = l.Equals("[wsl2]", StringComparison.OrdinalIgnoreCase); continue; }
                if (!inWsl2) continue;
                int eq = l.IndexOf('=');
                if (eq < 0 || !l.Substring(0, eq).Trim().Equals("processors", StringComparison.OrdinalIgnoreCase)) continue;
                int n;
                return int.TryParse(l.Substring(eq + 1).Trim(), out n) && n > 0 ? (int?)n : null;
            }
            return null;
        }

        // Whether a (lower-cased, backslashed) command line has this piece as a whole name: what follows it is the end, a quote,
        // a space, a comma or a path separator, not more of a name. A home of C:\mtg would otherwise match C:\mtg-old\bridge\bridge.js (c14-3).
        public static bool CommandHasPiece(string cmd, string piece)
        {
            if (string.IsNullOrEmpty(piece)) return true;
            if (cmd == null) return false;
            int at = 0;
            while ((at = cmd.IndexOf(piece, at, StringComparison.Ordinal)) >= 0)
            {
                int end = at + piece.Length;
                if (piece.EndsWith("\\") || end >= cmd.Length || "\\\" ,'".IndexOf(cmd[end]) >= 0) return true;
                at++;
            }
            return false;
        }

        // The last lines of a log's tail text; cut: the tail began inside the file, so its first line may be partial and is dropped
        // (a log just under the tail size starts at its first complete line, and that one stays, c17-5)
        public static List<string> TailLines(string t, bool cut, int lines)
        {
            var all = t.Replace("\r", "").Split('\n').ToList();
            if (cut && all.Count > 1) all.RemoveAt(0);
            return all.Where(s => s.Length > 0).Reverse().Take(lines).Reverse().ToList();
        }

        // A save backup's name is <save>-yyyyMMdd-HHmmss.json: the stamp sorts oldest to newest. The copy keeps the save's own
        // last-write time on Windows, so that time says when the save was written, not when it was backed up (c13-15).
        public static string BackupStamp(string fileName)
        {
            string n = Path.GetFileNameWithoutExtension(fileName ?? "");
            return n.Length >= 15 ? n.Substring(n.Length - 15) : n;
        }

        // Sets processors= and memory= in the [wsl2] section, keeping every other line and the file's line ends
        public static string SetWslLimits(string text, int cores, string memory)
        {
            string nl = text != null && text.Contains("\r\n") ? "\r\n" : (text != null && text.Contains("\n") ? "\n" : "\r\n");
            var lines = new List<string>(string.IsNullOrEmpty(text) ? new string[0] : text.Replace("\r\n", "\n").Split('\n'));
            if (lines.Count > 0 && lines[lines.Count - 1] == "") lines.RemoveAt(lines.Count - 1);
            int start = lines.FindIndex(s => s.Trim().Equals("[wsl2]", StringComparison.OrdinalIgnoreCase));
            if (start < 0)
            {
                if (lines.Count > 0 && lines[lines.Count - 1].Trim() != "") lines.Add("");
                lines.Add("[wsl2]");
                lines.Add("processors=" + cores);
                lines.Add("memory=" + memory);
                return string.Join(nl, lines) + nl;
            }
            int end = start + 1;
            while (end < lines.Count && !lines[end].Trim().StartsWith("[")) end++;
            bool gotP = false, gotM = false;
            for (int i = start + 1; i < end; i++)
            {
                string k = lines[i].Split('=')[0].Trim().ToLowerInvariant();
                if (k == "processors") { lines[i] = "processors=" + cores; gotP = true; }
                else if (k == "memory") { lines[i] = "memory=" + memory; gotM = true; }
            }
            int at = start + 1;
            if (!gotM) lines.Insert(at, "memory=" + memory);
            if (!gotP) lines.Insert(at, "processors=" + cores);
            return string.Join(nl, lines) + nl;
        }

        // ───────────────────────────── log trim (every 14 days, between games) ─────────────────────────────
        // The decisions; the file work is LogTrim (Controller.cs). docs/companion-app-spec.md §7.1.

        public const int TrimEveryDays = 14;
        public const string TrimStampName = "log-trim.stamp", ArchiveDirName = "log-archive", TrimmingSuffix = ".trimming";

        // the rolled logs: each keeps one previous roll as <name>.old, so about 4 weeks stays readable
        static readonly string[] RollNames = { "tts-console.log", "game-log.txt", "table-check.log", "guess-log.log", "companion.log" };

        // The stamp file's text: the last trim's time, UTC, round-trip format
        public static string TrimStampText(DateTime utc)
        {
            return utc.ToUniversalTime().ToString("o", System.Globalization.CultureInfo.InvariantCulture);
        }

        // The last trim's time (UTC) from the stamp file's text; null: no stamp, or one that can't be read
        public static DateTime? ParseTrimStamp(string text)
        {
            DateTime t;
            if (string.IsNullOrEmpty(text) || !DateTime.TryParse(text.Trim(), System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out t)) return null;
            return t;
        }

        // Due: no stamp, 14 days since it, or a stamp more than a day ahead of the clock (written while the clock was wrong,
        // it would otherwise hold the trim off until that date)
        public static bool TrimDue(DateTime? lastUtc, DateTime nowUtc)
        {
            if (!lastUtc.HasValue) return true;
            var since = nowUtc - lastUtc.Value;
            return since.TotalDays >= TrimEveryDays || since.TotalDays < -1;
        }

        // The last trim when the stamp is gone or unreadable: the newest .old roll's time (a roll keeps the log's own last
        // write, and companion.log is written up to the trim). A deleted stamp otherwise trimmed again at once and
        // deleted the .old copies of a few hours before (break-it test 2026-11-13). null: no stamp and no roll yet.
        public static DateTime? LastTrimOr(DateTime? stampUtc, IEnumerable<DateTime> oldRollsUtc)
        {
            if (stampUtc.HasValue) return stampUtc;
            DateTime? newest = null;
            foreach (var t in oldRollsUtc ?? new DateTime[0]) if (!newest.HasValue || t > newest.Value) newest = t;
            return newest;
        }

        // the .old rolls the trim makes, by file name (tts-console.log.old, companion.log.old...)
        public static bool IsTrimRoll(string fileName)
        {
            string n = (fileName ?? "").ToLowerInvariant();
            return n.EndsWith(".old") && RollNames.Contains(n.Substring(0, n.Length - 4));
        }

        // Trim now: due, not an observing copy, and no game (Can't tell waits too, as Locked says)
        public static bool TrimNow(bool due, Game game, bool observe) { return due && !observe && !Locked(game); }

        // What a log gets, by its file name; null: not the trim's to touch (the bridge log and its .1, which the bridge loop
        // rolls at 20 MB while cmd holds it open; the .old rolls; the archives; anything else in the folder)
        public static TrimKind? TrimKindOf(string fileName)
        {
            string n = (fileName ?? "").ToLowerInvariant();
            // the game history: compressed and kept; a .trimming is one a failed run renamed and couldn't compress
            if (n == "table-log.log" || n == "table-log.log" + TrimmingSuffix) return TrimKind.Archive;
            if (n.StartsWith("tts-stream") && n.EndsWith(".jsonl")) return TrimKind.Delete; // (MTG_RECORD recordings)
            if (RollNames.Contains(n)) return TrimKind.Roll;
            return null;
        }

        // The logs to trim, non-empty ones only: the logs folder (logs\ or tmp\), and in home mode bridge\ too, where a
        // bridge started without MTG_LOG_DIR (Start MTG.bat, tmp\bridge-loop.cmd) writes tts-console.log and game-log.txt.
        // A leftover .trimming comes before its live file, so the live file's rename to it finds the name free.
        // listDir: dir -> its files (full paths; none when missing); sizeOf: file -> bytes, or -1 when missing.
        public static List<TrimItem> TrimPlan(Layout l, Func<string, string[]> listDir, Func<string, long> sizeOf)
        {
            var dirs = new List<string> { l.LogsDir };
            if (!l.Friend) dirs.Add(Path.Combine(l.Home, "bridge"));
            var items = new List<TrimItem>();
            foreach (var dir in dirs)
                foreach (var f in listDir(dir) ?? new string[0])
                {
                    var kind = TrimKindOf(Path.GetFileName(f));
                    if (!kind.HasValue || string.Equals(f, l.BridgeLog, StringComparison.OrdinalIgnoreCase)) continue;
                    long size = sizeOf(f);
                    if (size > 0) items.Add(new TrimItem { Path = f, Kind = kind.Value, Size = size });
                }
            return items.OrderBy(i => i.Path.EndsWith(TrimmingSuffix, StringComparison.OrdinalIgnoreCase) ? 0 : 1).ToList();
        }

        // Where an archived log goes: log-archive\ beside it, <name>-<yyyy-MM-dd>.<ext>.gz, then -2, -3... when taken
        public static string ArchivePath(string liveFile, DateTime localNow, Func<string, bool> exists)
        {
            string dir = Path.Combine(Path.GetDirectoryName(liveFile), ArchiveDirName);
            string name = Path.GetFileNameWithoutExtension(liveFile), ext = Path.GetExtension(liveFile);
            string date = localNow.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
            for (int n = 1; ; n++)
            {
                string p = Path.Combine(dir, name + "-" + date + (n > 1 ? "-" + n : "") + ext + ".gz");
                if (!exists(p)) return p;
            }
        }

        // The one companion-log line about a trim
        public static string TrimSummary(IList<TrimDone> done)
        {
            if (done.Count == 0) return "log trim: nothing to trim.";
            var parts = new List<string>();
            long freed = 0;
            foreach (var d in done)
            {
                if (d.Error != null) { parts.Add(d.Name + " skipped (" + d.Error.Trim() + ")"); continue; }
                freed += d.Freed;
                if (d.Kind == TrimKind.Archive) parts.Add(d.Name + " archived (" + Mb(d.Before) + " to " + Mb(d.After) + " .gz)");
                else if (d.Kind == TrimKind.Delete) parts.Add(d.Name + " deleted (" + Mb(d.Before) + ")");
                else parts.Add(d.Name + " rolled to .old (" + Mb(d.Before) + ")");
            }
            return "log trim: freed " + Mb(freed) + "; " + string.Join(", ", parts) + ".";
        }

        public static string Mb(long bytes)
        {
            return (bytes / 1048576.0).ToString("0.0", System.Globalization.CultureInfo.InvariantCulture) + " MB";
        }

        // ───────────────────────────── small helpers ─────────────────────────────

        public static string Sha8(byte[] data)
        {
            using (var sha = SHA256.Create())
            {
                var h = sha.ComputeHash(data);
                var sb = new StringBuilder();
                for (int i = 0; i < 4; i++) sb.Append(h[i].ToString("x2"));
                return sb.ToString();
            }
        }

        // a light's new text worth a companion.log line: not when only a time in ms moved on a light that stays green
        // (the stack's "login 7 ms" changed every minute: 1,400 lines a day of nothing, break-it test 2026-11-13)
        public static bool LogLightChange(Light was, string wasText, Light now, string nowText)
        {
            if (was != now || now != Light.Green || wasText == null || nowText == null) return true;
            return Regex.Replace(wasText, "[0-9]+ ms", "# ms") != Regex.Replace(nowText, "[0-9]+ ms", "# ms");
        }

        public static string Clip(string s, int n) { if (s == null) return ""; return s.Length <= n ? s : s.Substring(0, n) + "…"; }

        // `docker compose` arguments for this layout's project and file
        public static string ComposeArgs(Layout l, string rest)
        {
            return "compose -p " + l.Project + " -f \"" + l.ComposeFile + "\" " + rest;
        }

        // APPDATA for the bridge's process: the bridge keeps the GIPHY key and the GIF favourites in %APPDATA%\MTG-TTS and,
        // with APPDATA unset, looks in ~/.config instead and finds no key (2026-11-14: a bridge started from an environment
        // without APPDATA). current: the variable as this process has it; known: the user's Roaming folder from Windows
        // (Environment.GetFolderPath, which doesn't read the variable). null: nothing to set.
        public static string AppDataFor(string current, string known)
        {
            return string.IsNullOrEmpty(current) && !string.IsNullOrEmpty(known) ? known : null;
        }

        // The relay key: MANABREW_SERVER_KEY in stack\.env, else the compose default
        public static string RelayKey(string envText)
        {
            if (envText != null)
                foreach (var line in envText.Replace("\r", "").Split('\n'))
                {
                    var t = line.Trim();
                    if (t.StartsWith("MANABREW_SERVER_KEY="))
                    {
                        var v = t.Substring("MANABREW_SERVER_KEY=".Length).Trim().Trim('"', '\'');
                        if (v.Length > 0) return v;
                    }
                }
            return "tts-local";
        }

        public static Light Worst(IEnumerable<Light> lights)
        {
            Light w = Light.Green;
            bool any = false, grey = true;
            foreach (var l in lights)
            {
                any = true;
                if (l != Light.Grey) grey = false;
                if (Rank(l) > Rank(w)) w = l;
            }
            if (!any || grey) return Light.Grey;
            return w;
        }

        // The header's light (the page's badge, the tray icon): the worst row, except after Stop everything, when it is
        // grey ("Stopped") whatever the rows still running say (Docker stays green, TTS may be open), a red row aside
        public static Light Overall(IEnumerable<Light> lights, bool everythingStopped)
        {
            var all = lights.ToList();
            if (everythingStopped) return all.Contains(Light.Red) ? Light.Red : Light.Grey;
            return Worst(all);
        }

        // The TTS row after Stop everything: Stop everything leaves TTS open, so the row says whether it runs
        public static Verdict TtsAfterStop(bool running)
        {
            return running ? new Verdict(Light.Green, "Tabletop Simulator is running (Stop everything leaves it open).")
                : new Verdict(Light.Grey, "Tabletop Simulator isn't running.");
        }

        static int Rank(Light l) { return l == Light.Red ? 4 : l == Light.Amber ? 3 : l == Light.Busy ? 2 : l == Light.Green ? 1 : 0; }

        // ───────────────────────────── Start engine ─────────────────────────────
        // Launching the app only checks (one read-only pass, then the watcher); the Start engine button runs the start
        // sequence (--start on the command line still starts it at launch, as every launch did before 2026-11-14).

        public const string NotStartedPhase = "Not started: press Start engine";
        public const string StoppedPhase = "Stopped. Start engine starts it again.";
        public const string StartHint = "The engine isn't running. Press Start engine (under Actions): it starts Docker Desktop if needed, the engine (relay and Forge room), installs the table save, starts the bridge and opens Tabletop Simulator. The lights show each step.\n\nOnly the host runs this app. Friends join your TTS game (Multiplayer) and need nothing else.";

        // the engine is up: Docker, the images, the stack and the bridge all green (the save and TTS don't decide it)
        public static bool EngineUp(IList<Light> rows)
        {
            return rows.Count >= 5 && rows[0] == Light.Green && rows[1] == Light.Green && rows[2] == Light.Green && rows[4] == Light.Green;
        }

        // A light before Start engine was pressed: a part that only isn't running yet is grey and points at Start engine
        // (no red light, no balloon, nothing started); a real problem (Docker not installed, a port taken, a missing
        // package file) keeps its light. step: 0-5 as Controller.Step*.
        public static Verdict BeforeStart(int step, Verdict v)
        {
            if (v == null) return v;
            switch (step)
            {
                case 0:
                    if (v.Action == Actions.StartDesktop) return new Verdict(Light.Grey, "Docker Desktop isn't running. Start engine starts it.");
                    if (v.Action == Actions.Wait) return new Verdict(Light.Grey, "Docker Desktop runs, but its engine isn't answering yet. Start engine waits for it.");
                    break;
                case 1:
                    if (v.Action == Actions.Load) return new Verdict(Light.Grey, "Not loaded yet. Start engine loads them from the package (first run: a few minutes).");
                    break;
                case 2:
                    if (v.Fix == Fixes.StackRestart && v.FixLabel == "Start the engine") return new Verdict(Light.Grey, "Not running. Start engine starts the relay and the Forge room.");
                    break;
                case 4:
                    if (v.Action == Actions.StartBridge) return new Verdict(Light.Grey, "Not running. Start engine starts it.");
                    break;
            }
            return v;
        }

        // "What to do next" (its lines end in \n; the window turns them into \r\n): the first hint of an amber or red
        // light; before Start engine, the first red light's hint (a real problem comes first), else the Start engine
        // sentence; else how to load the table in TTS
        public static string NextHint(IEnumerable<Verdict> rows, bool needsStart, string saveName)
        {
            var list = rows.Where(v => v != null).ToList();
            if (needsStart)
                return list.Where(v => v.Hint != null && v.Light == Light.Red).Select(v => v.Hint).FirstOrDefault() ?? StartHint;
            return list.Where(v => v.Hint != null && v.Light != Light.Green && v.Light != Light.Grey).Select(v => v.Hint).FirstOrDefault()
                ?? TtsHowTo(saveName) + "\n\nOnly the host runs this app. Friends join your TTS game (Multiplayer) and need nothing else.";
        }
    }

    // ───────────────────────────── fact types ─────────────────────────────

    public enum GameKind { None, On, CantTell }

    public class Game
    {
        public GameKind Kind; public string Text; public int Turn;
        public static Game On(string t, int turn) { return new Game { Kind = GameKind.On, Text = t, Turn = turn }; }
        public static Game None(string t) { return new Game { Kind = GameKind.None, Text = t }; }
        public static Game CantTell(string t) { return new Game { Kind = GameKind.CantTell, Text = t }; }
    }

    public enum HttpKind { Ok, Refused, Timeout, Error }

    public class HttpResult
    {
        public HttpKind Kind; public int Status; public string Body; public long Ms; public string Error;
        public static HttpResult Ok(string body) { return new HttpResult { Kind = HttpKind.Ok, Status = 200, Body = body }; }
        public static HttpResult Of(HttpKind k) { return new HttpResult { Kind = k, Error = k.ToString().ToLowerInvariant() }; }
    }

    public class DockerFacts
    {
        public bool CliFound, DesktopFound, Answers, DesktopRunning, Waiting, AccessDenied;
        public string OsType, Version; public int Cpus; public double WaitedSec;
    }

    public class ImageFacts
    {
        public bool Friend, LoadedAlready, Locked;
        public string RelayId, NodeId, WantRelay, WantNode, TarPath;
    }

    public class ContainerInfo
    {
        public bool Exists; public string Id, Name, State, Health, Image; public int Restarts;
    }

    public enum LoginKind { Ok, Refused, Closed, AuthFailed, Timeout, Error, Skipped, NotFound }

    public class LoginResult
    {
        public LoginKind Kind; public bool RoomFound; public string RoomStatus; public long Ms; public string Detail;
        // the engine build the room's node runs (its RoomInfo engine_build); null from a server too old to say
        public string EngineBuild;
    }

    public class Listener { public int Port; public int Pid; public string Name; public string CommandLine; }

    public class TtsFacts
    {
        public bool Running, VersionsOk, TableHeard, SteamFound, Home;
        public string Table, WantTable, SaveName;
        // seconds since the table last spoke to the bridge, and since this TTS started (null: unknown, e.g. an older
        // bridge): a table heard before this TTS started is the last session's, not a table loaded now
        public double? TableHeardAgoSec, TtsUpSec;
    }

    // the log trim: Archive (gzip into log-archive\, kept), Delete (recordings), Roll (to <name>.old, one kept)
    public enum TrimKind { Archive, Delete, Roll }

    public class TrimItem { public string Path; public TrimKind Kind; public long Size; }

    // one file's result: Before, its size; After, the .gz's (Archive); Freed, the bytes the disk got back; Error: skipped
    public class TrimDone { public string Name; public TrimKind Kind; public long Before, After, Freed; public string Error; }

    public class SaveEntry { public string Name; public long Size; public SaveEntry(string n, long s) { Name = n; Size = s; } }

    public class InstallState { public string SaveFile, SaveHash, SavesDir; }

    // what make-table.js (in the package's table folder) said
    public class TableBuild { public bool Ok, Missing; public string Stamp, Save, Workshop, Error; }

    public enum SaveKind { Skip, Adopt, Install, Update }

    public class SavePlan
    {
        public SaveKind Kind; public string File; public string Text;
        public SavePlan(SaveKind k, string f, string t) { Kind = k; File = f; Text = t; }
        public override string ToString() { return Kind + " " + File; }
    }

    // A few accessors over JavaScriptSerializer's Dictionary/object[] output
    public static class J
    {
        static JavaScriptSerializer Ser() { var s = new JavaScriptSerializer(); s.MaxJsonLength = int.MaxValue; s.RecursionLimit = 256; return s; }
        public static object Parse(string s) { if (string.IsNullOrEmpty(s)) return null; try { return Ser().DeserializeObject(s); } catch { return null; } }
        public static string Write(object o) { return Ser().Serialize(o); }
        public static bool Has(object o, string k) { var d = o as Dictionary<string, object>; return d != null && d.ContainsKey(k); }
        public static object Get(object o, string k) { var d = o as Dictionary<string, object>; object v; return d != null && d.TryGetValue(k, out v) ? v : null; }
        public static string Str(object o, string k) { var v = Get(o, k); return v == null ? null : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture); }
        public static bool Bool(object o, string k) { var v = Get(o, k); return v is bool && (bool)v; }
        public static int Int(object o, string k) { var v = Get(o, k); try { if (v == null) return 0; double d = Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture); return d > int.MaxValue ? int.MaxValue : d < int.MinValue ? int.MinValue : (int)d; } catch { return 0; } } // 2026-11-27: clamp, not 0: tableHeardMs passes 2^31 after 24.8 days
        public static object[] Arr(object o, string k) { var v = Get(o, k); var a = v as object[]; if (a != null) return a; var l = v as System.Collections.ArrayList; return l != null ? l.ToArray() : null; }
    }
}

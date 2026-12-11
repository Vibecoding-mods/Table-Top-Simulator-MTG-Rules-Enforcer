// The Controller's run state: one immutable value the worker replaces whole at each transition (Controller.Enter).
// It replaced six flags (checkPending, checking, engineStarted, everythingStopped, stoppedAt, resumeFrom) and the Phase
// text the watcher used to read back as state (jr-suite finding c13-13, 2026-12-10). The phase the window, the tray
// and the page show is made from it (Text), never the other way round.
//
// Not in it, on purpose: the queued run (Controller.pendingFrom, the worker's inbox: a press asks, the next turn runs),
// the one-shot options a press gives that run (forceFresh, forceLoad: kept until a run uses them), and ttsLaunched (TTS
// was opened once this session). They combine freely with every state, so they are not states of the run.
//
// Kinds and the changes of kind the worker makes (Allowed):
//   Launching   -> Checking (the check runs), Starting (a press or --start before it), Stopping
//   Checking    -> Launching (a press cut it short: due again), NotStarted, Ready (the engine already up)
//   NotStarted  -> Starting, Ready (the engine found up), Stopping
//   Starting    -> Ready, Halted, Interrupted, Stopping (a run that threw, then Stop)
//   Ready       -> Starting, Stopping
//   Halted      -> Starting, Stopping
//   Interrupted -> Starting, Stopping
//   Stopping    -> Stopped, and as Stopped (a stop that threw)
//   Stopped     -> NotStarted (Start engine's press), Starting, Checking (a check still due), Stopping
// Within a kind anything may change: the step (the next step checked or run), Ready's problem, a press's work. A
// press's own work (Restart engine, an update, a revert) shows over the state (Work) without changing it; the next
// change of state ends it, and a put-off update or revert puts the state back as it was.
using System;

namespace MtgCompanion
{
    public enum RunKind
    {
        Launching,   // the launch's read-only check is due: at launch (Step 0), or a press cut it short at Step
        Checking,    // that check is running, read only, at Step
        NotStarted,  // the check found the engine down, or Start engine ended a stop: Start engine starts it
        Starting,    // the start sequence is running, at Step (in observe mode: the read-only pass)
        Ready,       // the sequence ran to the end, or the engine was found up; Problem: a light is red
        Halted,      // the sequence stopped at Step on a red light; it carries on once that light turns green
        Interrupted, // a press cut the sequence short at Step; after the press's turn it carries on from there
        Stopping,    // Stop everything is running
        Stopped,     // Stop everything ran: the watcher pauses until a start
    }

    // what a press's own work shows over the run state, until the next transition
    public enum RunWork { None, Restarting, Updating, Reverting }

    public sealed class RunState
    {
        public readonly RunKind Kind;
        public readonly int Step;          // 1-6: the step checked, run, halted at or cut short at; Launching: 0 at launch
        public readonly bool Problem;      // Ready only: a light is red
        // The launch check is still owed. Always on Launching; a press can stop everything (and then start) before the
        // check it cut short has run again, and the check then still runs (as before the refactor), so NotStarted,
        // Stopping and Stopped can carry it too. Nothing else can.
        public readonly bool CheckDue;
        public readonly RunWork Work;
        public readonly string WorkWhat;   // Updating: the version; Reverting: the version gone back to

        RunState(RunKind kind, int step, bool problem, bool checkDue, RunWork work, string workWhat)
        {
            bool stepped = kind == RunKind.Checking || kind == RunKind.Starting || kind == RunKind.Halted || kind == RunKind.Interrupted;
            if (stepped ? step < 1 || step > 6 : kind == RunKind.Launching ? step < 0 || step > 6 : step != 0) throw new ArgumentException("run state: step " + step + " with " + kind);
            if (problem && kind != RunKind.Ready) throw new ArgumentException("run state: a problem without Ready");
            if (kind == RunKind.Launching && !checkDue) throw new ArgumentException("run state: Launching without its check due");
            if (checkDue && !(kind == RunKind.Launching || kind == RunKind.NotStarted || kind == RunKind.Stopping || kind == RunKind.Stopped)) throw new ArgumentException("run state: a check due with " + kind);
            if ((work == RunWork.Updating || work == RunWork.Reverting) != (workWhat != null)) throw new ArgumentException("run state: " + work + " with " + (workWhat ?? "nothing"));
            Kind = kind; Step = step; Problem = problem; CheckDue = checkDue; Work = work; WorkWhat = workWhat;
        }

        public static RunState Launch() { return new RunState(RunKind.Launching, 0, false, true, RunWork.None, null); }
        public static RunState CheckCut(int step) { return new RunState(RunKind.Launching, step, false, true, RunWork.None, null); }
        public static RunState Checking(int step) { return new RunState(RunKind.Checking, step, false, false, RunWork.None, null); }
        public static RunState NotStarted(bool checkDue) { return new RunState(RunKind.NotStarted, 0, false, checkDue, RunWork.None, null); }
        public static RunState Starting(int step) { return new RunState(RunKind.Starting, step, false, false, RunWork.None, null); }
        public static RunState Ready(bool problem) { return new RunState(RunKind.Ready, 0, problem, false, RunWork.None, null); }
        public static RunState Halted(int step) { return new RunState(RunKind.Halted, step, false, false, RunWork.None, null); }
        public static RunState Interrupted(int step) { return new RunState(RunKind.Interrupted, step, false, false, RunWork.None, null); }
        public static RunState Stopping(bool checkDue) { return new RunState(RunKind.Stopping, 0, false, checkDue, RunWork.None, null); }
        public static RunState Stopped(bool checkDue) { return new RunState(RunKind.Stopped, 0, false, checkDue, RunWork.None, null); }

        // this state with a press's work shown over it (what: Updating's version, Reverting's target)
        public RunState Doing(RunWork work, string what) { return new RunState(Kind, Step, Problem, CheckDue, work, what); }
        // another state with this one's work kept over it (the engine found up while a press's work still shows)
        public RunState KeepWork(RunState next) { return new RunState(next.Kind, next.Step, next.Problem, next.CheckDue, Work, WorkWhat); }

        // the menu's Stop everything is in effect (the header says Stopped, the watcher pauses)
        public bool EverythingStopped { get { return Kind == RunKind.Stopping || Kind == RunKind.Stopped; } }
        // a start sequence ran (or the engine was found up): parts not running are red, not "Start engine does this"
        public bool EngineStarted { get { return Kind == RunKind.Starting || Kind == RunKind.Ready || Kind == RunKind.Halted || Kind == RunKind.Interrupted; } }
        // the first step the last run didn't finish (Logic.StartFrom, Logic.ResumeAfterStop); 0 when there is none
        public int StoppedAt { get { return Kind == RunKind.Halted || Kind == RunKind.Interrupted ? Step : 0; } }

        // a change of kind the worker makes (the table above); a kind to itself is not a change of kind (false here)
        public static bool Allowed(RunKind from, RunKind to)
        {
            if (from == to) return false;
            switch (from)
            {
                case RunKind.Launching: return to == RunKind.Checking || to == RunKind.Starting || to == RunKind.Stopping;
                case RunKind.Checking: return to == RunKind.Launching || to == RunKind.NotStarted || to == RunKind.Ready;
                case RunKind.NotStarted: return to == RunKind.Starting || to == RunKind.Ready || to == RunKind.Stopping;
                case RunKind.Starting: return to == RunKind.Ready || to == RunKind.Halted || to == RunKind.Interrupted || to == RunKind.Stopping;
                case RunKind.Ready:
                case RunKind.Halted:
                case RunKind.Interrupted: return to == RunKind.Starting || to == RunKind.Stopping;
                default: // Stopping, Stopped
                    return to == RunKind.Stopped || to == RunKind.NotStarted || to == RunKind.Starting || to == RunKind.Checking || to == RunKind.Stopping;
            }
        }

        // the phase line (window, tray, page, log); observe: the companion only looks
        public string Text(bool observe)
        {
            switch (Work)
            {
                case RunWork.Restarting: return "Restarting the engine";
                case RunWork.Updating: return "Updating to " + WorkWhat;
                case RunWork.Reverting: return "Going back to " + WorkWhat;
            }
            switch (Kind)
            {
                case RunKind.Launching: return Step == 0 ? "Starting" : "Checking: step " + Step + " of 6"; // (cut short: where it was)
                case RunKind.Checking: return "Checking: step " + Step + " of 6";
                case RunKind.NotStarted: return Logic.NotStartedPhase;
                case RunKind.Starting: return observe ? "Checking (observe only)" : "Starting: step " + Step + " of 6";
                case RunKind.Ready: return observe ? "Observing (no changes)" : Problem ? "Ready, with a problem: see the red light" : "Ready";
                case RunKind.Halted: return "Stopped at step " + Step + " (" + Controller.Names[Step - 1] + "): see the red light";
                case RunKind.Interrupted: return "Interrupted";
                case RunKind.Stopping: return "Stopping";
                default: return Logic.StoppedPhase;
            }
        }

        // the phase counts as a button's work still going (Controller.WorkPending): the launch before its check, a start
        // sequence running, Restart engine's press, Stop everything (an update's or a revert's own state says theirs)
        public bool ShowsWork(bool observe)
        {
            if (Work != RunWork.None) return Work == RunWork.Restarting;
            return Kind == RunKind.Stopping || (Kind == RunKind.Starting && !observe) || (Kind == RunKind.Launching && Step == 0);
        }

        public override string ToString() { return Kind + (Step > 0 ? " " + Step : "") + (Problem ? " (problem)" : "") + (CheckDue ? " (check due)" : "") + (Work != RunWork.None ? " [" + Work + (WorkWhat != null ? " " + WorkWhat : "") + "]" : ""); }
    }
}

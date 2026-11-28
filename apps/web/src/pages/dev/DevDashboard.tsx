import type { DevRun } from "@document-review/contracts";
import { useSearchParams } from "react-router";
import { api } from "../../api.js";
import { usePolling } from "../../usePolling.js";
import { clock, runLabel, shortName } from "./labels.js";
import { RunView } from "./RunView.js";
import { type Activity, useActivity } from "./useActivity.js";
import "./dev.css";

const always = () => true;
/** A restart can take only a second, so the usual interval could miss it altogether. */
const WATCH_MS = 500;

/**
 * A page to talk over: pictures and a few words, all on one screen. Until an upload is picked, the
 * newest is shown, so a demo follows each upload without any clicks.
 */
export function DevDashboard() {
  const { data, error } = usePolling(api.devOverview, always, WATCH_MS);
  const activity = useActivity(data, error);
  const [params, setParams] = useSearchParams();
  const picked = params.get("run");
  const selected = picked ?? data?.runs[0]?.id;

  if (!data) {
    return <p className={error ? "notice error" : "muted"}>{error ?? "Loading…"}</p>;
  }
  return (
    <div className="dev">
      <div className="dev-top">
        <h1>Behind the scenes</h1>
        <button
          type="button"
          className={`dev-live ${picked ? "" : "on"}`}
          onClick={() => setParams({})}
        >
          {picked ? "Follow newest" : "● Following newest"}
        </button>
        <Uploads runs={data.runs} selected={selected} onPick={(id) => setParams({ run: id })} />
      </div>
      {selected ? (
        <RunView key={selected} id={selected} overview={data} offline={Boolean(error)} />
      ) : (
        <p className="panel dev-empty">Upload a PDF to start.</p>
      )}
      <Timeline activity={activity} />
    </div>
  );
}

interface UploadsProps {
  runs: DevRun[];
  selected: string | undefined;
  onPick: (id: string) => void;
}

function Uploads({ runs, selected, onPick }: UploadsProps) {
  return (
    <ul className="dev-uploads" aria-label="Uploads, newest first">
      {runs.map((run) => (
        <li key={run.id}>
          <button
            type="button"
            aria-pressed={run.id === selected}
            title={`${run.documentTitle} · ${runLabel(run)} · ${clock(run.createdAt)}`}
            onClick={() => onPick(run.id)}
          >
            <span className={`dev-dot ${run.status}`} />
            {shortName(run)}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Left to right in time, so an interruption and the recovery can be pointed at. */
function Timeline({ activity }: { activity: Activity[] }) {
  return (
    <section className="dev-timeline" aria-label="Live activity">
      <strong>Live</strong>
      {activity.length === 0 && <span className="muted">Waiting for a change…</span>}
      <ol aria-live="polite">
        {activity.map((entry) => (
          <li key={entry.id} className={entry.tone} title={clock(entry.at)}>
            {entry.text}
            {entry.about && <small>{entry.about}</small>}
          </li>
        ))}
      </ol>
    </section>
  );
}

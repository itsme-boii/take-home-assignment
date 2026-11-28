import type { DevField, DevOverview, DevRunDetail } from "@document-review/contracts";
import { useCallback } from "react";
import { Link } from "react-router";
import { api } from "../../api.js";
import { humanize, plural } from "../../format.js";
import { usePolling } from "../../usePolling.js";
import { Icon } from "./Icon.js";
import { isStandIn, runLabel } from "./labels.js";
import { type Stage, toStages } from "./stages.js";

const always = () => true;
const STATE_MARKS = { done: "✓", failed: "✕", stopped: "■", active: "", waiting: "" } as const;

interface Props {
  id: string;
  overview: DevOverview;
  offline: boolean;
}

export function RunView({ id, overview, offline }: Props) {
  const load = useCallback(() => api.devRun(id), [id]);
  const { data: run, error } = usePolling(load, always);

  if (!run) {
    return <p className={error ? "notice error" : "muted"}>{error ?? "Loading…"}</p>;
  }
  return (
    <>
      <section className={`panel dev-journey ${offline ? "offline" : ""}`}>
        <div className="dev-journey-title">
          <h2 title={run.documentTitle}>{run.documentTitle}</h2>
          <span className={`dev-pill ${run.status}`}>
            Version {run.versionNumber} · {runLabel(run)}
          </span>
          {run.status === "extracted" && (
            <Link to={`/documents/${run.documentId}?version=${run.versionNumber}`}>
              Open in app
            </Link>
          )}
        </div>
        <Flow stages={toStages(run, overview.queue)} />
        <Store overview={overview} offline={offline} />
        {offline && <p className="dev-offline">App offline · reconnecting…</p>}
        {run.failure && <p className="dev-problem">{run.failure.message}</p>}
      </section>
      {run.fields.length > 0 && <Fields fields={run.fields} />}
      <Exchange run={run} />
    </>
  );
}

function Flow({ stages }: { stages: Stage[] }) {
  return (
    <ol className="dev-flow">
      {stages.map((stage) => (
        <li key={stage.key} className={stage.state} aria-label={`${stage.title}: ${stage.state}`}>
          <span className="dev-node">
            <Icon name={stage.key} />
            <span className="dev-mark" aria-hidden="true">
              {STATE_MARKS[stage.state]}
            </span>
          </span>
          <strong>{stage.title}</strong>
          <span className="dev-fact">{stage.fact}</span>
          {stage.badge && <span className="dev-badge">{stage.badge}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Drawn under the whole flow, because every stage writes here. */
function Store({ overview, offline }: { overview: DevOverview; offline: boolean }) {
  const { stored } = overview;
  const counts: [number, string][] = [
    [stored.documents, "document"],
    [stored.versions, "version"],
    [stored.values, "value"],
    [stored.reviews, "review"],
  ];
  return (
    <div className="dev-store">
      <Icon name="database" />
      <strong>Postgres keeps everything</strong>
      {counts.map(([count, word]) => (
        <span key={word}>{plural(count, word)}</span>
      ))}
      {offline && <span className="attention">last seen</span>}
    </div>
  );
}

const FIELD_STATES = {
  carried: { mark: "↷", label: "Carried over" },
  reviewed: { mark: "✓", label: "Reviewed" },
  pending: { mark: "!", label: "Needs review" },
  missing: { mark: "✕", label: "Not found" },
} as const;

function fieldState(field: DevField): keyof typeof FIELD_STATES {
  if (field.carriedOver) return "carried";
  if (field.reviewState !== "pending") return "reviewed";
  return field.value === null ? "missing" : "pending";
}

/** Names and states only. The values themselves belong to the app. */
function Fields({ fields }: { fields: DevField[] }) {
  const used = new Set(fields.map(fieldState));
  return (
    <div className="dev-fields">
      <ul aria-label="Fields">
        {fields.map((field) => {
          const state = fieldState(field);
          return (
            <li key={field.fieldKey} className={state}>
              <span aria-hidden="true">{FIELD_STATES[state].mark}</span>
              {humanize(field.fieldKey)}
              <span className="dev-hidden">: {FIELD_STATES[state].label}</span>
            </li>
          );
        })}
      </ul>
      <p aria-hidden="true">
        {Object.entries(FIELD_STATES)
          .filter(([state]) => used.has(state as keyof typeof FIELD_STATES))
          .map(([state, { mark, label }]) => (
            <span key={state} className={state}>
              {mark} {label}
            </span>
          ))}
      </p>
    </div>
  );
}

function Exchange({ run }: { run: DevRunDetail }) {
  const waiting = run.status === "queued" || run.status === "extracting";
  return (
    <section className="dev-exchange">
      <Pane
        title="Sent to AI"
        text={run.prompt}
        empty={waiting ? "Not sent yet" : "Nothing sent"}
      />
      <Pane
        title={isStandIn(run.model) ? "Fake AI replied" : "AI replied"}
        text={run.rawResponse && prettyJson(run.rawResponse)}
        empty={waiting ? "Waiting for the answer…" : "No reply"}
      />
    </section>
  );
}

/** Document and model text is rendered as text only, never as markup. */
function Pane({ title, text, empty }: { title: string; text: string | null; empty: string }) {
  return (
    <div className="panel dev-pane">
      <h3>{title}</h3>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: lets the keyboard scroll the text. */}
      <pre tabIndex={0} className={text ? "" : "empty"}>
        {text || empty}
      </pre>
    </div>
  );
}

function prettyJson(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

import { useEffect, useState } from "react";
import { LuChevronDown, LuChevronUp, LuX } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import "./backgroundJobsPanel.css";

export interface BackgroundJob {
  readonly id: string;
  readonly command: string;
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly isDetached: boolean;
}

export function visibleBackgroundJobs(jobs: readonly BackgroundJob[]): BackgroundJob[] {
  return jobs.filter((job) => job.status === "running");
}

export function backgroundJobsPollIntervalMs(active: boolean, runningJobCount: number): number | null {
  return active || runningJobCount > 0 ? 2_000 : null;
}

export type BackgroundJobsPanelVisibility = "open" | "collapsed" | "dismissed";
export type BackgroundJobsPanelAction = "toggle-collapse" | "dismiss" | "restore" | "reset";

export function reduceBackgroundJobsPanelVisibility(
  current: BackgroundJobsPanelVisibility,
  action: BackgroundJobsPanelAction,
): BackgroundJobsPanelVisibility {
  if (action === "dismiss") return "dismissed";
  if (action === "restore" || action === "reset") return "open";
  return current === "collapsed" ? "open" : "collapsed";
}

export function BackgroundJobsPanel({ sessionId, active = false }: {
  readonly sessionId: string | undefined;
  readonly active?: boolean;
}) {
  const [jobs, setJobs] = useState<BackgroundJob[]>([]);
  const [error, setError] = useState(false);
  const [details, setDetails] = useState<string>();
  const [output, setOutput] = useState("");
  const [visibility, setVisibility] = useState<BackgroundJobsPanelVisibility>("open");
  const pollInterval = backgroundJobsPollIntervalMs(active, jobs.length);

  useEffect(() => {
    setJobs([]);
    setError(false);
    setDetails(undefined);
    setOutput("");
    setVisibility("open");
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    let refreshing = false;
    const controller = new AbortController();
    const refresh = async () => {
      if (refreshing || disposed) return;
      refreshing = true;
      try {
        const response = await fetch(
          "/api/background/jobs?sessionId=" + encodeURIComponent(sessionId),
          { signal: controller.signal },
        );
        if (!response.ok) return;
        const data = await response.json() as { jobs: BackgroundJob[] };
        const visibleJobs = visibleBackgroundJobs(data.jobs);
        if (!disposed) {
          setJobs(visibleJobs);
          if (visibleJobs.length === 0) {
            setDetails(undefined);
            setError(false);
          }
        }
        if (details && visibleJobs.some((job) => job.id === details)) {
          const status = await fetch("/api/background/jobs", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId, id: details, action: "status" }),
            signal: controller.signal,
          });
          if (status.ok && !disposed) {
            const data = await status.json() as { output: string; result?: { content: string } };
            if (!disposed) setOutput(data.output || data.result?.content || translate("background.running"));
          }
        }
      } catch {
        // The workspace server may be restarting.
      } finally {
        refreshing = false;
      }
    };
    void refresh();
    const timer = pollInterval === null ? undefined : setInterval(() => void refresh(), pollInterval);
    return () => {
      disposed = true;
      controller.abort();
      if (timer !== undefined) clearInterval(timer);
    };
  }, [sessionId, details, pollInterval]);

  async function action(job: BackgroundJob, actionName: "detach" | "cancel") {
    try {
      const response = await fetch("/api/background/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, id: job.id, action: actionName }),
      });
      if (!response.ok) throw new Error("Request failed");
      const result = await response.json() as { ok?: boolean };
      if (result.ok === false) throw new Error("Job is no longer running");
      setError(false);
      setJobs((current) => current.map((item) => item.id !== job.id ? item
        : actionName === "detach" ? { ...item, isDetached: true } : item));
    } catch {
      setError(true);
    }
  }

  async function showOutput(job: BackgroundJob) {
    if (details === job.id) { setDetails(undefined); return; }
    try {
      const response = await fetch(
        "/api/background/jobs?sessionId=" + encodeURIComponent(sessionId ?? ""),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId, id: job.id, action: "status" }),
        },
      );
      if (!response.ok) throw new Error("Request failed");
      const data = await response.json() as { output: string; result?: { content: string } };
      setOutput(data.output || data.result?.content || translate("background.running"));
      setDetails(job.id);
      setError(false);
    } catch {
      setError(true);
    }
  }

  if (!jobs.length) return null;
  if (visibility === "dismissed") {
    return <button
      type="button"
      className="background-jobs__restore"
      aria-label={translate("background.expand")}
      onClick={() => setVisibility((state) => reduceBackgroundJobsPanelVisibility(state, "restore"))}
    >
      <span className="background-jobs__restore-dot" aria-hidden="true" />
      {translate("background.jobCount", { count: jobs.length })}
      <span>{translate("background.expand")}</span>
    </button>;
  }

  return <section className="background-jobs" data-collapsed={visibility === "collapsed"} aria-label={translate("background.title")}>
    <header className="background-jobs__header">
      <div className="background-jobs__heading">
        <strong>{translate("background.title")}</strong>
        <span>{translate("background.jobCount", { count: jobs.length })}</span>
      </div>
      <div className="background-jobs__header-actions">
        <button
          type="button"
          aria-label={translate(visibility === "collapsed" ? "background.expand" : "background.collapse")}
          title={translate(visibility === "collapsed" ? "background.expand" : "background.collapse")}
          onClick={() => setVisibility((state) => reduceBackgroundJobsPanelVisibility(state, "toggle-collapse"))}
        >{visibility === "collapsed" ? <LuChevronUp size={14} /> : <LuChevronDown size={14} />}</button>
        <button
          type="button"
          className="background-jobs__close"
          aria-label={translate("background.close")}
          title={translate("background.close")}
          onClick={() => { setVisibility((state) => reduceBackgroundJobsPanelVisibility(state, "dismiss")); setDetails(undefined); }}
        ><LuX size={14} /></button>
      </div>
    </header>
    {visibility !== "collapsed" && <div className="background-jobs__body">
      {jobs.map((job) => <div className="background-jobs__item" key={job.id}>
        <div className="background-jobs__row">
          <span className="background-jobs__command" title={job.command}>{job.command}</span>
          <span className="background-jobs__status" data-status={job.status}>{translate("background." + job.status)}</span>
          {job.status === "running" && (!job.isDetached
            ? <button type="button" onClick={() => void action(job, "detach")}>{translate("background.detach")}</button>
            : <button type="button" onClick={() => void action(job, "cancel")}>{translate("background.cancel")}</button>)}
          {job.isDetached && <button type="button" aria-expanded={details === job.id}
            onClick={() => void showOutput(job)}>{translate("background.output")}</button>}
        </div>
        {details === job.id && <pre className="background-jobs__output">{output}</pre>}
      </div>)}
      {error && <span role="alert">{translate("background.error")}</span>}
    </div>}
  </section>;
}

import { useEffect, useState } from "react";
import { translate } from "../I18n/i18n.js";
import "./backgroundJobsPanel.css";

interface Job {
  readonly id: string;
  readonly command: string;
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly isDetached: boolean;
}

export function BackgroundJobsPanel({ sessionId }: { readonly sessionId: string | undefined }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState(false);
  const [details, setDetails] = useState<string>();
  const [output, setOutput] = useState("");
  useEffect(() => {
    setJobs([]);
    setError(false);
    setDetails(undefined);
    setOutput("");
  }, [sessionId]);
  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/background/jobs?sessionId=${encodeURIComponent(sessionId)}`);
        if (!response.ok) return;
        const data = await response.json() as { jobs: Job[] };
        if (!disposed) setJobs(data.jobs.filter((job) => job.isDetached || job.status === "running"));
        if (details) {
          const status = await fetch("/api/background/jobs", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId, id: details, action: "status" }),
          });
          if (status.ok && !disposed) {
            const data = await status.json() as { output: string; result?: { content: string } };
            if (!disposed) setOutput(data.output || data.result?.content || translate("background.running"));
          }
        }
      } catch { /* The workspace server may be restarting. */ }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => { disposed = true; clearInterval(timer); };
  }, [sessionId, details]);

  async function action(job: Job, action: "detach" | "cancel") {
    try {
      const response = await fetch("/api/background/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, id: job.id, action }),
      });
      if (!response.ok) throw new Error("Request failed");
      const result = await response.json() as { ok?: boolean };
      if (result.ok === false) throw new Error("Job is no longer running");
      setError(false);
      setJobs((current) => current.map((item) => item.id !== job.id ? item
        : action === "detach" ? { ...item, isDetached: true } : item));
    } catch { setError(true); }
  }

  async function showOutput(job: Job) {
    if (details === job.id) { setDetails(undefined); return; }
    try {
      const response = await fetch(`/api/background/jobs?sessionId=${encodeURIComponent(sessionId ?? "")}`, { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, id: job.id, action: "status" }),
      });
      if (!response.ok) throw new Error("Request failed");
      const data = await response.json() as { output: string; result?: { content: string } };
      setOutput(data.output || data.result?.content || translate("background.running"));
      setDetails(job.id);
      setError(false);
    } catch { setError(true); }
  }

  if (!jobs.length) return null;
  return <section className="background-jobs" aria-label={translate("background.title")}>
    {jobs.map((job) => <div key={job.id}><div className="background-jobs__row">
      <span className="background-jobs__command" title={job.command}>{job.command}</span>
      <span className="background-jobs__status">{translate(`background.${job.status}`)}</span>
      {job.status === "running" && (!job.isDetached
        ? <button type="button" onClick={() => void action(job, "detach")}>{translate("background.detach")}</button>
        : <button type="button" onClick={() => void action(job, "cancel")}>{translate("background.cancel")}</button>)}
      {job.isDetached && <button type="button" aria-expanded={details === job.id}
        onClick={() => void showOutput(job)}>{translate("background.output")}</button>}
    </div>
      {details === job.id && <pre className="background-jobs__output">{output}</pre>}
    </div>)}
    {error && <span role="alert">{translate("background.error")}</span>}
  </section>;
}

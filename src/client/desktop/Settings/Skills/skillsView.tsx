import { useEffect, useState } from "react";

type SkillSummary = {
  readonly name: string;
  readonly description: string;
  readonly source: "project" | "user" | "builtin";
  readonly origin: "authored" | "learned" | "builtin";
  readonly always: boolean;
};

type SkillDetail = SkillSummary & {
  readonly path: string;
  readonly body: string;
};

export function SkillsView() {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [selected, setSelected] = useState<SkillDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/skills")
      .then(async (response) => {
        const body = await response.json() as { skills?: SkillSummary[]; error?: string };
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        if (active) setSkills(body.skills ?? []);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function openSkill(skill: SkillSummary) {
    setError("");
    try {
      const response = await fetch(`/api/skills?name=${encodeURIComponent(skill.name)}`);
      const body = await response.json() as { skill?: SkillDetail; error?: string };
      if (!response.ok || !body.skill) throw new Error(body.error ?? "Could not load this skill.");
      setSelected(body.skill);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return <div className="mc-settings__inner mc-skills">
    <section className="mc-settings__section">
      <header>
        <h2>Skills</h2>
        <p>查看当前 Agent 可用的工作区、用户级和内置操作说明。具体内容按需读取进上下文。</p>
      </header>
      {error && <p className="git-error" role="alert">{error}</p>}
      <div className="mc-settings__card mc-skills__browser">
        <div className="mc-skills__list" aria-label="可用 Skills">
          {loading ? <p className="mc-learning__empty">正在读取…</p>
            : skills.length === 0 ? <p className="mc-learning__empty">还没有可用的 Skills。</p>
              : skills.map((skill) => <button
                  className="mc-skills__item"
                  data-active={selected?.name === skill.name}
                  key={skill.name}
                  onClick={() => void openSkill(skill)}
                >
                  <strong>{skill.name}</strong>
                  <span>{skill.description}</span>
                  <small>{sourceLabel(skill.source)}{skill.always ? " · 始终注入" : ""}</small>
                </button>)}
        </div>
        <article className="mc-skills__detail">
          {selected ? <>
            <div className="mc-skills__detail-head">
              <div><h3>{selected.name}</h3><p>{selected.path}</p></div>
              <span>{sourceLabel(selected.source)}</span>
            </div>
            <pre>{selected.body || "此 Skill 没有正文。"}</pre>
          </> : <p className="mc-learning__empty">选择一项查看内容。</p>}
        </article>
      </div>
    </section>
  </div>;
}

function sourceLabel(source: SkillSummary["source"]): string {
  return ({ project: "工作区", user: "用户", builtin: "内置" })[source];
}

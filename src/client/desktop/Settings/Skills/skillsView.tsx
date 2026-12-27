import { useEffect, useState } from "react";
import { translate } from "../../I18n/i18n.js";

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
    const loadSkills = () => {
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
    };
    loadSkills();
    window.addEventListener("vibe-harness:skills-changed", loadSkills);
    window.addEventListener("vibe-harness:extensions-changed", loadSkills);
    return () => {
      active = false;
      window.removeEventListener("vibe-harness:skills-changed", loadSkills);
      window.removeEventListener("vibe-harness:extensions-changed", loadSkills);
    };
  }, []);

  async function openSkill(skill: SkillSummary) {
    setError("");
    try {
      const response = await fetch(`/api/skills?name=${encodeURIComponent(skill.name)}`);
      const body = await response.json() as { skill?: SkillDetail; error?: string };
      if (!response.ok || !body.skill) throw new Error(body.error ?? `HTTP ${response.status}`);
      setSelected(body.skill);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return <div className="mc-settings__inner mc-skills">
    <section className="mc-settings__section">
      <header>
          <h2>{translate("skills.title")}</h2>
        <p>{translate("skills.description")}</p>
      </header>
      {error && <p className="git-error" role="alert">{error}</p>}
      <div className="mc-settings__card mc-skills__browser">
        <div className="mc-skills__list" aria-label={translate("skills.list")}>
          {loading ? <p className="mc-learning__empty">{translate("skills.loading")}</p>
            : skills.length === 0 ? <p className="mc-learning__empty">{translate("skills.empty")}</p>
              : skills.map((skill) => <button
                  className="mc-skills__item"
                  data-active={selected?.name === skill.name}
                  key={skill.name}
                  onClick={() => void openSkill(skill)}
                >
                  <strong>{skill.name}</strong>
                  <span>{skill.description}</span>
                  <small>{sourceLabel(skill.source)}{skill.always ? ` · ${translate("skills.always")}` : ""}</small>
                </button>)}
        </div>
        <article className="mc-skills__detail">
          {selected ? <>
            <div className="mc-skills__detail-head">
              <div><h3>{selected.name}</h3><p>{selected.path}</p></div>
              <span>{sourceLabel(selected.source)}</span>
            </div>
            <pre>{selected.body || translate("skills.emptyBody")}</pre>
          </> : <p className="mc-learning__empty">{translate("skills.select")}</p>}
        </article>
      </div>
    </section>
  </div>;
}

function sourceLabel(source: SkillSummary["source"]): string {
  return translate(({ project: "skills.project", user: "skills.user", builtin: "skills.builtin" })[source]);
}

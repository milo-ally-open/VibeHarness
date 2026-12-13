import { useState } from "react";
import { LuArrowRight, LuCheck, LuChevronLeft } from "react-icons/lu";
import type { AskUserQuestion } from "@vibeharness/agent";

export interface AskUserCardRequest {
  readonly callId: string;
  readonly sessionId: string;
  readonly questions: readonly AskUserQuestion[];
}

export function AskUserCard({
  request,
  onAnswer,
}: {
  readonly request: AskUserCardRequest;
  readonly onAnswer: (callId: string, answers: readonly string[]) => Promise<void>;
}) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Readonly<Record<number, string>>>({});
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const questions = request.questions;
  if (questions.length === 0) return null;

  const currentStep = Math.min(step, questions.length - 1);
  const question = questions[currentStep]!;
  const submit = async (lastAnswer?: string) => {
    if (submitting) return;
    setSubmitting(true);
    const finalAnswers = {
      ...answers,
      ...(lastAnswer === undefined ? {} : { [currentStep]: lastAnswer.trim() }),
    };
    const values = questions.map((_, index) =>
      finalAnswers[index]?.trim() || "（未回答）");
    try {
      await onAnswer(request.callId, values);
    } finally {
      setSubmitting(false);
    }
  };
  const choose = (answer: string) => {
    if (currentStep + 1 === questions.length) {
      void submit(answer);
      return;
    }
    setAnswers((current) => ({ ...current, [currentStep]: answer.trim() }));
    setDraft("");
    setStep(currentStep + 1);
  };

  return (
    <section className="mc-askuser" role="dialog" aria-label="回答 Agent 的问题">
      <header className="mc-askuser__header">
        <span className="mc-askuser__eyebrow">需要你的意见</span>
        {questions.length > 1 && (
          <span className="mc-askuser__progress">{currentStep + 1} / {questions.length}</span>
        )}
      </header>
      <h2 className="mc-askuser__question">{question.question}</h2>
      <div className="mc-askuser__options">
        {question.options.map((option, index) => {
          const description = question.descriptions?.[index]?.trim();
          return (
            <button
              className="mc-askuser__option"
              data-primary={index === 0}
              disabled={submitting}
              key={`${index}-${option}`}
              onClick={() => choose(option)}
              type="button"
            >
              <span className="mc-askuser__option-index">{String.fromCharCode(65 + index)}</span>
              <span className="mc-askuser__option-text">
                <span>{option}</span>
                {description && <small>{description}</small>}
              </span>
              <LuArrowRight size={15} />
            </button>
          );
        })}
      </div>
      <form
        className="mc-askuser__custom"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim()) choose(draft);
          else if (currentStep + 1 === questions.length) void submit("");
          else choose("");
        }}
      >
        <input
          aria-label="输入其他回答"
          disabled={submitting}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="也可以输入自己的回答…"
          value={draft}
        />
        <button disabled={submitting || !draft.trim()} type="submit" aria-label="提交回答">
          <LuCheck size={15} />
        </button>
      </form>
      <footer className="mc-askuser__footer">
        <button
          className="mc-askuser__text-button"
          disabled={submitting || currentStep === 0}
          onClick={() => {
            setStep((value) => Math.max(0, value - 1));
            setDraft(answers[currentStep - 1] ?? "");
          }}
          type="button"
        >
          <LuChevronLeft size={14} /> 上一题
        </button>
        <button
          className="mc-askuser__text-button"
          disabled={submitting}
          onClick={() => void submit()}
          type="button"
        >
          跳过剩余问题
        </button>
      </footer>
    </section>
  );
}

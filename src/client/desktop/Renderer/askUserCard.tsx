import { useState } from "react";
import { LuArrowRight } from "react-icons/lu";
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
  const skipRest = () => {
    const values = questions.map((_, index) =>
      index < currentStep ? answers[index]?.trim() || "（未回答）" : "（未回答）");
    if (submitting) return;
    setSubmitting(true);
    void onAnswer(request.callId, values)
      .finally(() => setSubmitting(false));
  };

  return (
    <section className="mc-planconfirm" role="dialog" aria-label="回答 Agent 的问题">
      <p className="mc-planconfirm__title">
        {questions.length > 1 && (
          <span className="mc-planconfirm__progress">
            {currentStep + 1} / {questions.length}
          </span>
        )}
        {question.question}
      </p>
      <p className="mc-planconfirm__sub">
        {questions.length > 1
          ? "选择一个答案，或在下方直接输入 · 选择后自动进入下一题"
          : "选择一个答案，或在下方直接输入"}
      </p>
      <div className="mc-planconfirm__group">
        {question.options.map((option, index) => {
          const description = question.descriptions?.[index]?.trim();
          return (
            <button
              className="mc-planconfirm__option"
              data-primary={index === 0 ? "true" : undefined}
              disabled={submitting}
              key={`${index}-${option}`}
              onClick={() => choose(option)}
              type="button"
            >
              <span className="mc-planconfirm__num">{String.fromCharCode(65 + index)}</span>
              <span
                className="mc-planconfirm__label"
                data-stacked={description ? "true" : undefined}
              >
                <span>{option}</span>
                {description && <span className="mc-planconfirm__desc">{description}</span>}
              </span>
              <LuArrowRight size={15} />
            </button>
          );
        })}
      </div>
      <form
        className="mc-planconfirm__option"
        data-field="true"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim()) choose(draft);
        }}
      >
        <span className="mc-planconfirm__num">✎</span>
        <input
          className="mc-planconfirm__input"
          aria-label="输入其他回答"
          disabled={submitting}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && draft.trim()) {
              event.preventDefault();
              choose(draft);
            }
          }}
          placeholder="其他想法，Enter 直接进入下一题"
          value={draft}
        />
      </form>
      {questions.length > 1 && (
        <footer className="mc-planconfirm__footer" data-single={currentStep === 0 ? "true" : undefined}>
          {currentStep > 0 && (
            <button
              className="mc-planconfirm__back"
              disabled={submitting}
              onClick={() => {
                setStep((value) => Math.max(0, value - 1));
                setDraft(answers[currentStep - 1] ?? "");
              }}
              type="button"
            >
              ‹ 上一题
            </button>
          )}
          <button
            className="mc-planconfirm__back"
            disabled={submitting}
            onClick={skipRest}
            type="button"
          >
            不回答，跳过剩余 ›
          </button>
        </footer>
      )}
    </section>
  );
}

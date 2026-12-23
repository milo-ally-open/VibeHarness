import { useState } from "react";
import { translate } from "../I18n/i18n.js";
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
      finalAnswers[index]?.trim() || translate("chat.unanswered"));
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
      index < currentStep ? answers[index]?.trim() || translate("chat.unanswered") : translate("chat.unanswered"));
    if (submitting) return;
    setSubmitting(true);
    void onAnswer(request.callId, values)
      .finally(() => setSubmitting(false));
  };

  return (
    <section className="mc-planconfirm" role="dialog" aria-label={translate("chat.answerAgent")}>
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
          ? translate("chat.chooseNext")
          : translate("chat.chooseAnswer")}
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
          aria-label={translate("chat.otherAnswer")}
          disabled={submitting}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && draft.trim()) {
              event.preventDefault();
              choose(draft);
            }
          }}
          placeholder={translate("chat.otherPlaceholder")}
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
              {translate("chat.previousQuestion")}
            </button>
          )}
          <button
            className="mc-planconfirm__back"
            disabled={submitting}
            onClick={skipRest}
            type="button"
          >
            {translate("chat.skipQuestions")}
          </button>
        </footer>
      )}
    </section>
  );
}

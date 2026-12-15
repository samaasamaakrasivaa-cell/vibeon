"use client";

import { useLayoutEffect, useRef, useState, type ComponentProps, type FocusEvent } from "react";
import { useTaskRole } from "./store";

type AnswerTextProps = {
  value: string;
  onAnswer: (value: string) => void;
  onType?: (value: string) => void;
  normalize?: (value: string) => string;
};

function useTextAnswer({ value, onAnswer, onType, normalize }: AnswerTextProps) {
  const waitForBlur = useTaskRole() === "teacher";
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  return {
    value: draft ?? value,
    change(raw: string) {
      const next = normalize ? normalize(raw) : raw;
      if (waitForBlur) {
        pending.current = next;
        setDraft(next);
      } else {
        onAnswer(next);
      }
      onType?.(next);
    },
    commit() {
      const next = pending.current;
      if (next === null) return;
      pending.current = null;
      setDraft(null);
      if (next !== value) onAnswer(next);
    },
  };
}

type Input = AnswerTextProps & Omit<ComponentProps<"input">, "value" | "onChange">;
type Textarea = AnswerTextProps & Omit<ComponentProps<"textarea">, "value" | "onChange">;

export function AnswerInput({ value, onAnswer, onType, normalize, onBlur, ...props }: Input) {
  const answer = useTextAnswer({ value, onAnswer, onType, normalize });
  return <input {...props} value={answer.value} onChange={(event) => answer.change(event.currentTarget.value)}
    onBlur={(event: FocusEvent<HTMLInputElement>) => { answer.commit(); onBlur?.(event); }} />;
}

export function AnswerTextarea({ value, onAnswer, onType, normalize, onBlur, fit, ...props }: Textarea & { fit?: boolean }) {
  const answer = useTextAnswer({ value, onAnswer, onType, normalize });
  const input = {
    ...props, value: answer.value,
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => answer.change(event.currentTarget.value),
    onBlur: (event: FocusEvent<HTMLTextAreaElement>) => { answer.commit(); onBlur?.(event); },
  };
  return fit ? <FittingTextarea {...input} /> : <textarea {...input} />;
}

/** Grow with the text and recalculate when the available width changes. */
export function FittingTextarea({ className, onChange, value, defaultValue, ...props }: Omit<ComponentProps<"textarea">, "ref">) {
  const ref = useRef<HTMLTextAreaElement>(null);
  function resize() {
    const field = ref.current;
    if (!field) return;
    field.style.height = "auto";
    const borders = field.offsetHeight - field.clientHeight;
    field.style.height = `${field.scrollHeight + borders}px`;
  }
  useLayoutEffect(() => { resize(); }, [value, defaultValue]);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return;
      width = field.clientWidth;
      resize();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, []);
  return <textarea {...props} ref={ref} rows={1} className={`fit-textarea ${className ?? ""}`} value={value}
    defaultValue={defaultValue} onChange={event => { resize(); onChange?.(event); }} />;
}

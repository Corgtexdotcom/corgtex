import { useId, useSyncExternalStore } from "react";

const subscribe = () => () => {};

type Answer = {
  value: string;
  label: string;
  hint?: string;
  recommended?: string;
  editLabel?: string;
  onEdit?: (text: string) => void;
  readOnly?: boolean;
};

type Props = {
  label: string;
  name: string;
  options: readonly [Answer, Answer];
  otherLabel: string;
  placeholder: string;
  otherName: string;
  otherReadOnly?: boolean;
  value: string;
  text: string;
  onSelect: (value: string) => void;
  onText: (text: string) => void;
  maxLength?: number;
  disabled?: boolean;
};

// A choice changes a draft only. The parent owns confirmation, permissions
// and the meaning of a written alternative (a reply or proposed terms).
export function ReplyChoices({
  label, name, options, otherLabel, placeholder, otherName, otherReadOnly, value, text,
  onSelect, onText, maxLength = 2000, disabled,
}: Props) {
  const id = useId();
  // Don't let native form state get ahead of the draft while the page hydrates.
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  function radio(key: string, title: string) {
    return <input type="radio" id={id + key} name={name} value={key} aria-label={title}
      checked={value === key} onChange={() => onSelect(key)}
      onKeyDown={event => {
        // Enter in a workspace form must never post an answer while comparing choices.
        if (event.key === "Enter") {
          event.preventDefault();
          onSelect(key);
        }
      }}/>;
  }
  return <fieldset className="cx-replies" data-replies aria-label={label} disabled={!ready || disabled}>
    {options.map(option => {
      const active = value === option.value;
      const edit = active && option.onEdit;
      return <div className="cx-reply" data-choice={option.value} key={option.value}>
        {radio(option.value, [option.label || option.editLabel, option.recommended, option.hint].filter(Boolean).join(". "))}
        <div className="cx-copy">
          <label htmlFor={id + option.value}>
            {!edit && <span>{option.label || option.editLabel}</span>}
            {option.recommended && <small>{option.recommended}</small>}
          </label>
          {edit && <textarea className="cx-answer" name="message" rows={2} readOnly={option.readOnly}
            aria-label={option.editLabel ?? label} autoComplete="off" maxLength={maxLength}
            value={option.label} placeholder={option.editLabel} onChange={e => edit(e.target.value)}/>}
          {option.hint && <span className="cx-hint">{option.hint}</span>}
        </div>
      </div>;
    })}
    <div className="cx-reply" data-choice="other">
      {radio("other", otherLabel)}
      <div className="cx-free">
        <label htmlFor={id + "-text"}>{otherLabel}</label>
        <textarea className="cx-other" id={id + "-text"} rows={1} name={otherName} autoComplete="off" readOnly={otherReadOnly}
          aria-label={otherLabel} maxLength={maxLength} value={text} placeholder={placeholder}
          onClick={() => { if (value !== "other") onSelect("other"); }}
          onChange={e => {
            if (value !== "other") onSelect("other");
            onText(e.target.value);
          }}/>
      </div>
    </div>
  </fieldset>;
}

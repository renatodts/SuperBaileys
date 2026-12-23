import { type ReactNode, useId } from 'react';

export interface FieldGroupProps {
  title: ReactNode;
  /** One short sentence, only when the title is not enough. */
  description?: ReactNode;
  children: ReactNode;
}

/** Fields that are filled together, under a title; a light line parts one group from the next. */
export function FieldGroup({ title, description, children }: FieldGroupProps) {
  const id = useId();
  return (
    <section className="ui-field-group" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {description !== undefined && <p className="ui-field-group-desc">{description}</p>}
      {children}
    </section>
  );
}

/**
 * The fields of a form, in two columns where they fit. Each child is a `<label>` with its text, its
 * control and at most one line of help: the three are rows of the grid itself, so labels, controls and
 * helps line up across a row however long one of them is. A field that would be alone in a row takes
 * all of it; `wide` always does. Styles: `@superbaileys/ui/form.css`.
 */
export function Fields({ label, children }: { label?: string; children: ReactNode }) {
  return label ? (
    <section className="ui-fields" aria-label={label}>
      {children}
    </section>
  ) : (
    <div className="ui-fields">{children}</div>
  );
}

/** What the number of a field counts ("hours"), inside the field, at its end. */
export function WithUnit({ unit, children }: { unit: string; children: ReactNode }) {
  return (
    // drawn by the stylesheet, so it is never part of the field's name
    <span className="ui-unit" data-unit={unit}>
      {children}
    </span>
  );
}

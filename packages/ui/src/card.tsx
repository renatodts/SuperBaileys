import type { ReactNode } from 'react';

export interface CardProps {
  title: ReactNode;
  /** One short line that guides the user (never the tool's internal rules). */
  description?: ReactNode;
  /** Buttons at the right of the title bar. */
  actions?: ReactNode;
  /** Accessible name of the section; defaults to the title when it is text. */
  label?: string;
  className?: string;
  children?: ReactNode;
}

/**
 * A group of settings or facts with a title bar (38-base-components, AD-055): a `<section>` named
 * by its title, an optional description and actions, then its content, split by `CardSection`.
 * Styles: `@superbaileys/ui/card.css`.
 */
export function Card({ title, description, actions, label, className, children }: CardProps) {
  return (
    <section
      className={`ui-card${className ? ` ${className}` : ''}`}
      aria-label={label ?? (typeof title === 'string' ? title : undefined)}
    >
      <header className="ui-card-head">
        <div>
          <h2>{title}</h2>
          {description !== undefined && <p className="ui-card-desc">{description}</p>}
        </div>
        {actions !== undefined && <div className="ui-card-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export interface CardSectionProps {
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}

/** One part of a `Card`, divided from the one before it by a line. */
export function CardSection({ title, description, children }: CardSectionProps) {
  return (
    <div className="ui-card-section">
      {title !== undefined && <h3>{title}</h3>}
      {description !== undefined && <p className="ui-card-desc">{description}</p>}
      {children}
    </div>
  );
}

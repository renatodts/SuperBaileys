import type { ReactNode } from 'react';

export interface CardProps {
  title: ReactNode;
  /** What the card is about, drawn in a soft tile beside the title. */
  icon?: ReactNode;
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
 * A group of settings or facts with a title bar (41-base-components, AD-057): a `<section>` named
 * by its title, an optional description and actions, then its content, split by `CardSection`.
 * Styles: `@superbaileys/ui/card.css`.
 */
export function Card({ title, icon, description, actions, label, className, children }: CardProps) {
  return (
    <section
      className={`ui-card${className ? ` ${className}` : ''}`}
      aria-label={label ?? (typeof title === 'string' ? title : undefined)}
    >
      <header className="ui-card-head">
        {icon !== undefined && (
          <span className="ui-card-icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <div className="ui-card-title">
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

/**
 * The facts of a large card: one per line, parted by light lines, on a soft background. Each has
 * its name, its value and, at the end of the line, what can be done with it.
 */
export function Facts({ children }: { children: ReactNode }) {
  return (
    <div className="ui-facts">
      <dl>{children}</dl>
    </div>
  );
}

export interface FactProps {
  label: ReactNode;
  /** Beside the name; decorative. */
  icon?: ReactNode;
  /** A button or a link at the end of the line. */
  action?: ReactNode;
  children: ReactNode;
}

/** One line of `Facts`. */
export function Fact({ label, icon, action, children }: FactProps) {
  return (
    <div className="ui-fact">
      <dt>
        {icon}
        {label}
      </dt>
      <dd>
        <div>{children}</div>
        {action}
      </dd>
    </div>
  );
}

/** What is only good to know, in small letters at the foot of a card, under a line. */
export function CardFoot({ children }: { children: ReactNode }) {
  return <footer className="ui-card-foot">{children}</footer>;
}

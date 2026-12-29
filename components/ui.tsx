"use client";

import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref, type SyntheticEvent } from "react";
import { ArrowRightIcon, CaretRightIcon, type Icon, SpinnerGapIcon, StarIcon } from "./icons";
import { type LoadError, formatDate } from "@/lib/models";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost";
  pending?: boolean;
};

export function Button({ variant = "primary", pending = false, className = "", children, disabled, ...props }: ButtonProps) {
  return (
    <button type="button" {...props} disabled={disabled || pending} aria-busy={pending || undefined} className={`button button-${variant} ${className}`}>
      <span className="button-content">{children}</span>
      {pending ? <SpinnerGapIcon size={18} className="button-spinner spin" aria-hidden="true"/> : null}
    </button>
  );
}

export function focusIfLost(element: HTMLElement | null) {
  if (element && (!document.activeElement || document.activeElement === document.body)) element.focus({ preventScroll: true });
}

export function TextButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return <button className="text-button" onClick={onClick}>{children}</button>;
}

export function FavoriteToggle({ favorite, pending = false, onClick, ref }: { favorite: boolean; pending?: boolean; onClick: () => void; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} className={`icon-button favorite-button${favorite ? " is-favorite" : ""}`} aria-pressed={favorite} aria-busy={pending || undefined} aria-label={favorite ? "Retirer des favoris" : "Ajouter aux favoris"} onClick={onClick}>
      <StarIcon size={19} weight={favorite ? "fill" : "light"}/>
    </button>
  );
}

export function SkipLink() {
  return <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); document.getElementById("main-content")?.focus(); }}>Aller au contenu</a>;
}

export function Brand() {
  return <span className="sidebar-brand">Vélo’v<span className="brand-plus">+</span></span>;
}

export function PageHeading({ title, freshAt }: { title: ReactNode; freshAt: string | null }) {
  return <div><h1>{title}</h1>{freshAt ? <p className="fresh-at">Mis à jour à {formatDate(freshAt, { hour: "2-digit", minute: "2-digit" })}</p> : null}</div>;
}

export function CircleArrow({ outline = false }: { outline?: boolean }) {
  return <span className={`circle-arrow${outline ? " is-outline" : ""}`}><ArrowRightIcon size={13} weight="bold" aria-hidden="true"/></span>;
}


export function Eyebrow({ icon: TagIcon, children }: { icon: Icon; children: ReactNode }) {
  return <span className="eyebrow"><span className="eyebrow-icon"><TagIcon size={13} weight="bold" aria-hidden="true"/></span>{children}</span>;
}

export function CardTag({ icon: TagIcon, children }: { icon: Icon; children: ReactNode }) {
  return <span className="card-tag"><span className="card-tag-icon"><TagIcon size={13} weight="bold" aria-hidden="true"/></span>{children}</span>;
}

export function SelectField<T extends string>({ label, hideLabel = false, value, options, onChange, placeholder, className = "" }: { label: string; hideLabel?: boolean; value: T; options: { value: T; label: string; short?: string }[]; onChange: (value: T) => void; placeholder?: string; className?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listbox = useRef<HTMLUListElement>(null);
  const found = options.findIndex((option) => option.value === value);
  const selected = placeholder && found < 0 ? -1 : Math.max(0, found);

  useEffect(() => {
    if (!open) return;
    listbox.current?.focus({ preventScroll: true });
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  useEffect(() => {
    if (open) listbox.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  function show() {
    setActive(Math.max(0, selected));
    setOpen(true);
  }

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function choose(index: number) {
    const next = options[index];
    if (next && next.value !== value) onChange(next.value);
    close();
  }

  function onTriggerKeyDown(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    show();
  }

  function onListKeyDown(event: KeyboardEvent) {
    const moves: Record<string, number> = { ArrowDown: Math.min(active + 1, options.length - 1), ArrowUp: Math.max(active - 1, 0), Home: 0, End: options.length - 1 };
    if (event.key === "Tab") return setOpen(false);
    if (event.key in moves) setActive(moves[event.key]);
    else if (event.key === "Enter") choose(active);
    else if (event.key === "Escape") close();
    else if (event.key !== " ") return;
    event.preventDefault();
  }

  function chooseOnSpaceKeyUpSoTriggerStaysClosed(event: KeyboardEvent) {
    if (event.key === " ") choose(active);
  }

  return (
    <div className={`select-field ${className}`}>
      <span className={hideLabel ? "sr-only" : "select-label"} id={`${id}-label`}>{label}</span>
      <div className="select-control" ref={root}>
        <button ref={trigger} type="button" className="select-trigger" aria-haspopup="listbox" aria-expanded={open}
          aria-controls={open ? `${id}-list` : undefined} aria-labelledby={`${id}-label ${id}-value`}
          onClick={() => (open ? close() : show())} onKeyDown={onTriggerKeyDown}>
          <span className="select-value" id={`${id}-value`}>
            {placeholder ? <span className="select-placeholder" aria-hidden={selected !== -1 || undefined}>{placeholder}</span> : null}
            {options.map((option, index) => (
              <span key={option.value} aria-hidden={index !== selected || undefined}>
                {option.short ? <><span className="select-long">{option.label}</span><span className="select-short">{option.short}</span></> : option.label}
              </span>
            ))}
          </span>
          <span className="select-chevron"><CaretRightIcon size={14} weight="bold" aria-hidden="true"/></span>
        </button>
        {open ? (
          <ul ref={listbox} id={`${id}-list`} className="select-popover" role="listbox" tabIndex={-1} aria-labelledby={`${id}-label`}
            aria-activedescendant={`${id}-option-${active}`} onKeyDown={onListKeyDown} onKeyUp={chooseOnSpaceKeyUpSoTriggerStaysClosed}>
            {options.map((option, index) => (
              <li key={option.value} id={`${id}-option-${index}`} role="option" aria-selected={index === selected}
                className={`select-option${index === active ? " is-active" : ""}`}
                onPointerEnter={() => setActive(index)} onClick={() => choose(index)}>
                {option.label}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

export function SelectSkeleton({ options, className = "" }: { options: { label: string; short?: string }[]; className?: string }) {
  return (
    <div className={`select-field ${className}`} aria-hidden="true">
      <div className="select-control">
        <span className="select-trigger skeleton">
          <span className="select-value">
            {options.map((option, index) => (
              <span key={option.label} aria-hidden={index ? true : undefined}>
                {option.short ? <><span className="select-long">{option.label}</span><span className="select-short">{option.short}</span></> : option.label}
              </span>
            ))}
          </span>
          <span className="select-chevron"/>
        </span>
      </div>
    </div>
  );
}

export function Ghost({ children }: { children: ReactNode }) {
  return <span className="skeleton-text" aria-hidden="true">{children}</span>;
}

const failureLayouts = { page: "dashboard-error", inline: "notice-error", floating: "notice-error map-error", banner: "notice-error account-down" };

export function LoadFailure({ failure, layout, pending = false, onRetry, children }: { failure: LoadError; layout: keyof typeof failureLayouts; pending?: boolean; onRetry: () => void; children?: ReactNode }) {
  return (
    <div className={failureLayouts[layout]} role="alert">
      <p className="failure-text">{failure.message}{children}</p>
      <Button variant="secondary" pending={pending} onClick={onRetry}>Réessayer</Button>
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="empty-state">{children}</p>;
}

export function SectionHeading({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="section-heading"><h2>{title}</h2>{children}</div>;
}

let lockedBy = 0;
let unlockedOverflow = "";

function lockScroll() {
  if (!lockedBy) unlockedOverflow = document.body.style.overflow;
  lockedBy += 1;
  document.body.style.overflow = "hidden";
  return () => {
    lockedBy -= 1;
    if (!lockedBy) document.body.style.overflow = unlockedOverflow;
  };
}

export function Modal({ children, titleId, onClose, className = "" }: { children: ReactNode; titleId: string; onClose: () => void; className?: string }) {
  const element = useRef<HTMLDialogElement>(null);
  const closing = useRef(onClose);
  const left = useRef(false);
  const pressedOutside = useRef(false);
  useEffect(() => { closing.current = onClose; if (left.current && !element.current?.getClientRects().length) onClose(); });
  useEffect(() => {
    const leave = () => { left.current = true; closing.current(); };
    window.addEventListener("hashchange", leave);
    return () => window.removeEventListener("hashchange", leave);
  }, []);
  useEffect(() => {
    const dialog = element.current;
    const previous = document.activeElement;
    const unlockScroll = lockScroll();
    dialog?.showModal();
    return () => {
      dialog?.close();
      unlockScroll();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  function reopenWhenBrowserForcedItShut(event: SyntheticEvent<HTMLDialogElement>) {
    const dialog = event.currentTarget;
    if (event.target !== dialog || dialog.open || !dialog.isConnected) return;
    dialog.showModal();
    onClose();
  }

  return (
    <dialog className={`modal ${className}`} ref={element} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose(); }} onClose={reopenWhenBrowserForcedItShut}
      onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (event.target === event.currentTarget && pressedOutside.current) onClose(); }}>
      <div className="modal-content">{children}</div>
    </dialog>
  );
}


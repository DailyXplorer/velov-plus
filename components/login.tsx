"use client";

import { useState, type FormEvent } from "react";
import { MapPinIcon } from "./icons";
import { Button } from "./ui";
import { loginError } from "@/lib/models";
import { forgetting } from "@/lib/forget";

const GUEST_FAILED = "Le mode sans compte n’a pas pu s’ouvrir. Réessayez.";

export function Login({ onConnected, onGuest, notice = null }: { onConnected: () => void; onGuest: () => void; notice?: string | null }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"login" | "guest" | null>(null);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy("login");
    setError("");
    try {
      await forgetting.settled();
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), code })
      });
      const text = await response.text();
      if (!response.ok) {
        setError(loginError(text));
        return;
      }
      setCode("");
      onConnected();
    } catch {
      setError("La connexion n’a pas abouti. Vérifiez votre accès à Internet.");
    } finally {
      setBusy(null);
    }
  }

  async function continueAsGuest() {
    if (busy) return;
    setBusy("guest");
    setError("");
    if (await forgetting.forget()) { onGuest(); return; }
    setError(GUEST_FAILED);
    setBusy(null);
  }

  return (
    <main className="login-layout">
      <section className="login-content" aria-labelledby="login-title">
        <h1 id="login-title">Vélo’v<span className="brand-plus">+</span></h1>
        <p className="login-intro">Connectez-vous avec vos identifiants Vélo’v.</p>
        {notice ? <p className="login-notice" role="status">{notice}</p> : null}
        <form onSubmit={submit} className="login-form" aria-label="Connexion Vélo’v">
          <label className="field"><span>Adresse e-mail</span>
            <input name="email" type="email" autoComplete="username" required maxLength={254}
              value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy !== null}
            />
          </label>
          <label className="field"><span>Code secret</span>
            <input name="password" type="password" inputMode="numeric" autoComplete="current-password"
              pattern="[0-9]{6}" minLength={6} maxLength={6} required
              onInvalid={(event) => event.currentTarget.setCustomValidity(event.currentTarget.value ? "Votre code secret n’est pas complet." : "")}
              value={code} onChange={(event) => { event.target.setCustomValidity(""); setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); }}
              disabled={busy !== null}
            />
          </label>
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <Button type="submit" pending={busy === "login"} disabled={busy !== null}>
            Se connecter
          </Button>
          <a className="text-link" href="https://velov.grandlyon.com/" target="_blank" rel="noreferrer">Code oublié ?</a>
        </form>
        <Button variant="ghost" className="login-guest" pending={busy === "guest"} disabled={busy !== null} onClick={continueAsGuest}><MapPinIcon size={18} weight="light" aria-hidden="true"/>Continuer sans compte</Button>
      </section>
    </main>
  );
}

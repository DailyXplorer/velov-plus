import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("scrolling menus take no scrollbar width, so the row highlight keeps the same inset on both sides", () => {
  const css = source("app/globals.css");
  for (const menu of [".select-popover", ".stations-explorer .stations-list"]) {
    const escaped = menu.replace(/[.*]/g, "\\$&");
    assert.match(css, new RegExp(`${escaped}[^{]*\\{[^}]*scrollbar-width: none;`));
    assert.match(css, new RegExp(`${escaped}::-webkit-scrollbar[^{]*\\{ display: none; \\}`));
    assert.doesNotMatch(css, new RegExp(`(^|\\n)${escaped} \\{[^}]*scrollbar-gutter`));
  }
});

test("account actions no longer display experimental labels, without removing their confirmations", () => {
  for (const file of ["auto-renewal", "via-action", "contact-support", "invite-friend"]) {
    const component = source(`components/${file}.tsx`);
    assert.doesNotMatch(component, /Expérimental/);
    assert.match(component, /Confirmer/);
    assert.match(component, /<Modal/);
  }
});

test("the renewal setting uses the subscription card inset, not a second horizontal padding", () => {
  assert.match(source("components/auto-renewal.tsx"), /className="setting-row renewal-setting"/);
  assert.match(source("app/globals.css"), /\.account-section \.renewal-setting\s*\{[^}]*padding-inline:\s*0;/);
});

test("contact support keeps the form without a secondary mail link", () => {
  const source = readFileSync(new URL("../components/contact-support.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Ouvrir ma messagerie à la place|mailto:/);
  assert.match(source, /Écrire au service client/);
  assert.match(source, />Confirmer</);
});

const dialogs = ["account-actions", "auto-renewal", "contact-support", "via-action", "invite-friend", "bike-actions"];

test("a confirmed action closes its dialog: no success panel, no second button to dismiss it", () => {
  const success = /Coordonnées enregistrées|Utilisation automatique (activée|désactivée)\.|Station (ajoutée aux|retirée des) favoris|Message envoyé au service client|Vélo’v vous accorde 15 minutes|Vélo déverrouillé à la borne|Demande envoyée|success=/;
  for (const file of dialogs) {
    const component = source(`components/${file}.tsx`);
    assert.doesNotMatch(component, success, file);
    if (file !== "invite-friend" && file !== "bike-actions") assert.doesNotMatch(component.replace(/(?:isUncertain\(failure\)|uncertain(?: && failure)?|step\.kind === "uncertain") \? (?:<>)?<Button variant="\w+"(?: disabled=\{\w+\})? onClick=\{\w+\}>Fermer</g, ""), />Fermer<|"Fermer" :/, file);
  }
});

test("the profile confirmation is the question alone, without a before/after list", () => {
  const component = source("components/account-actions.tsx");
  assert.match(component, /title="Enregistrer les modifications \?" onClose=\{closed\}\n\s+onDone=[^\n]*\n\s+run=\{[^\n]*\}\/>/);
  assert.doesNotMatch(component, /Avant :|\.changes\b/);
});

test("failures stay in the dialog as the French message alone, and Confirmer stays available to retry", () => {
  for (const file of dialogs) {
    const component = source(`components/${file}.tsx`);
    assert.doesNotMatch(component, /HTTP |Code \{|httpStatus \|\||TransactionState|\.raw\b/, file);
    assert.match(component, />Confirmer</, file);
  }
});

test("no screen renders a technical line: it goes to the browser console only", () => {
  for (const file of ["ui", "dashboard", "companion", "station-bikes", "stats", "trip-sheet", "guest", "login", "toast", ...dialogs]) {
    assert.doesNotMatch(source(`components/${file}.tsx`), /bike-action-raw|<Raw|RawLine|RawStatus|\.raw\b|HTTP \{/, file);
  }
  assert.doesNotMatch(source("app/globals.css"), /bike-action-raw/);
});

test("after a failure whose outcome is uncertain, the dialog says so and offers Fermer alone, never Confirmer again", () => {
  for (const file of ["invite-friend", "contact-support", "via-action"]) {
    const component = source(`components/${file}.tsx`);
    assert.match(component, /isUncertain\(\w+\) \? <p className="uncertain-note">\{[^}]*UNCERTAIN/, file);
  }
  for (const [file, again] of [["contact-support", "Écrire un nouveau message"]]) {
    assert.match(source(`components/${file}.tsx`), new RegExp(`\\{failure && isUncertain\\(failure\\) \\? <><Button variant="ghost" onClick=\\{\\w+\\}>Fermer<\\/Button><Button variant="secondary" onClick=\\{\\w+\\}>${again}<\\/Button><\\/> : <>[\\s\\S]*?>Confirmer<\\/Button><\\/>\\}`), file);
  }
  const bike = source("components/bike-actions.tsx");
  const states = /if \(failure && uncertain\) return \(([\s\S]*?)\n  \);\n  if \(failure\) \{([\s\S]*?)\n  \}\n  return \(([\s\S]*?)\n  \);/.exec(bike);
  assert.ok(states, "uncertain, refused and first question are three separate screens");
  assert.match(states[1], /onClick=\{onClose\}>Fermer<\/Button><Button pending=\{checking\} onClick=\{onVerify\}>Vérifier</);
  assert.doesNotMatch(states[1], /onConfirm|Confirmer|Réessayer/, "an unknown result never offers to send again");
  assert.match(states[2], /onClick=\{onOther\}>Choisir un autre vélo</);
  assert.match(states[2], /onClick=\{onConfirm\}>Réessayer</);
  assert.match(states[3], /onClick=\{onCancel\}>Annuler<[\s\S]*onClick=\{onConfirm\}>Confirmer</);
  assert.match(bike, /if \(action === "book" && isUncertain\(outcome\)\) account\?\.changed\(\);/);
  const invite = source("components/invite-friend.tsx");
  assert.match(invite, /const settled = shown !== null && \(shown\.ok \|\| isUncertain\(shown\)\)/);
  assert.match(invite, /: uncertain \? <Button variant="secondary"[^\n]*>Vérifier mes points<\/Button>\n\s+: !settled \? <Button[^\n]*>Confirmer</);
});

test("the invite code keeps its result with Copier and Fermer", () => {
  const invite = source("components/invite-friend.tsx");
  assert.match(invite, /settled \? "Fermer" : "Annuler"/);
  assert.match(invite, /"Copié" : "Copier"/);
});

test("a successful rating shows nothing: the trip-ended sheet closes and the detail sheet drops the rating card", () => {
  const rating = source("components/trip-sheet.tsx");
  assert.doesNotMatch(rating, /Merci|trip-rate-done|kind: "done" \}/);
  assert.match(rating, /function rated\(\) \{\n\s+ratedHere\.add\(trip\.id\);\n\s+forgetStats\(\);\n\s+onRated\(\);\n\s+\}/);
  assert.match(rating, /<RateBike trip=\{trip\} bikeNumber=\{trip\.bikeNumber\} onLater=\{close\} onRated=\{close\}\/>/);
  assert.match(rating, /const rated = trip\.isRated === true \|\| ratedHere\.has\(trip\.id\) \|\| ratedNow === trip\.id;/);
  assert.match(rating, /\{!rated && [^\n]*<RateBike [^\n]*onRated=\{\(\) => setRatedNow\(trip\.id\)\}\/>/);
  assert.doesNotMatch(source("app/globals.css"), /trip-rate-done/);
});

test("the unlock instruction is given before confirming, since the sheet closes on success", () => {
  const bike = source("components/bike-actions.tsx");
  assert.match(bike, /Vous aurez ensuite \{RELEASE_SECONDS\}\s?secondes pour appuyer sur le bouton de la borne \{place\.standNumber\} et retirer le vélo/);
  assert.match(bike, /<p className=\"bike-action-place\">\{place\.stationName\} · Borne \{place\.standNumber\}<\/p>/);
  assert.match(bike, /`Déverrouiller le vélo \$\{place\.bikeNumber\}\s\?`/);
  assert.match(bike, /onDone\(\);/);
  assert.match(source("components/station-bikes.tsx"), /<StationActions bike=\{opened\.bike\} station=\{station\} onDone=\{onClose\} onOther=\{\(\) => \{ back\(\); void load\(\); \}\}\/>/);
});

test("F1: unlock and booking go through the shared operation store, and the drawers cannot close while sending", () => {
  const bike = source("components/bike-actions.tsx");
  assert.match(bike, /await runOnce\(operations, key, \(\) => sendBikeAction\(action, \{ \.\.\.place, account: account\?\.email \?\? null, second: invited \}\), \{\n\s+keep: true, meta: \{ stationNumber: place\.stationNumber, standNumber: place\.standNumber, bikeNumber: place\.bikeNumber, sentAt \},/);
  assert.match(bike, /useOperation\(keyOf\("unlock"\)\)/);
  assert.match(bike, /useOperation\(keyOf\("book"\)\)/);
  assert.doesNotMatch(bike, /inFlight/);
  assert.match(bike, /reserving && !wantsUnlock \?/);
  assert.match(bike, /useEffect\(\(\) => \{ if \(bookedNow && reservingKey\) \{ void operations\.clear\(reservingKey, reservingId\); setFailure\(null\); setStep\(\{ kind: "start" \}\); \} \}/);
  assert.match(bike, /<Modal titleId="booking-unlock-title" onClose=\{sending \? \(\) => \{\} : onClose\}>/);
  const drawer = source("components/station-bikes.tsx");
  assert.match(drawer, /function back\(\) \{\n\s+if \(sending\) return;/);
  assert.match(drawer, /<Modal titleId="station-bikes-title" onClose=\{sending \? \(\) => \{\} : onClose\}/);
  assert.match(drawer, /onClick=\{back\} disabled=\{sending\}/);
  assert.match(drawer, /onClick=\{onClose\} disabled=\{sending\} aria-label="Fermer"/);
  assert.match(source("components/operations.ts"), /addEventListener\("storage"/);
});

test("F2: the invite state lives in the store, Obtenir une invitation keeps it, and a retry needs a complete history first", () => {
  const invite = source("components/invite-friend.tsx");
  assert.match(invite, /runOnce\(operations, operationKey, [\s\S]*?\{ keep: true, meta: \{ cost, balance: balance \?\? -1, sentAt: Date\.now\(\) \} \}\)/);
  assert.match(invite, /function open\(\) \{\n\s+if \(!operation\) setOutcome\(null\);/);
  assert.match(invite, /uncertain && verification\?\.kind === "not-debited" \? <Button onClick=\{\(\) => void retry\(\)\}>Je n’ai pas été débité, réessayer<\/Button>/);
  assert.equal(invite.match(/débité, réessayer/g)?.length, 1);
  assert.match(invite, /async function retry\(\) \{\n\s+if \(!operationKey \|\| justSettled\(\)\) return;[\s\S]*?await retryVerified\(operations, operationKey, verification, /);
  assert.match(invite, /\{uncertain \|\| verification\?\.kind === "debited" \? <a className="text-link" href="#account">Écrire au service client<\/a> : null\}/);
  assert.doesNotMatch(invite, /pendingAccounts|finally \{/);
  assert.match(invite, /accountJson\(`\/api\/account\/rewards\?since=\$\{sentAt - DEBIT_SLACK\}`, rewardsHistorySchema, /);
  assert.match(invite, /inviteDebit\(\{ sentAt, at: held\.at, cost: Number\(held\.meta\.cost\) \}, history, Date\.now\(\)\)/);
  assert.doesNotMatch(invite, /readDashboard|rewards\.balance/);
});

test("a code received by another page or tab is shown before anything can be paid again", () => {
  const invite = source("components/invite-friend.tsx");
  assert.match(invite, /async \(\): Promise<PromoResult> => \{\n\s+const received = receivedElsewhere\(storageKey\);\n\s+if \(received\) return received;\n\s+const answer = await sendPromoCode\(digest, cost\);/);
  assert.match(invite, /if \(!idle \|\| !storageKey\) return;\n\s+const received = receivedElsewhere\(storageKey\);[\s\S]*?\}, \[idle, storageKey\]\);/);
  assert.equal(invite.match(/sendPromoCode\(/g)?.length, 1);
});

test("confirmation titles keep a non-breaking space before the question mark", () => {
  assert.match(source("components/invite-friend.tsx"), /<h2 id=\{titleId\}>\{shown\?\.ok \? "Votre invitation" : "Obtenir une invitation\u00a0\?"\}<\/h2>/);
  assert.match(source("components/invite-friend.tsx"), /\{shown\?\.ok \? null : <p>\{costText\} points sont débités/);
  assert.match(source("components/contact-support.tsx"), /<h2 id=\{titleId\}>Envoyer au service client\u00a0\?<\/h2>/);
});

test("F3: profile, favourites, auto-spend, renewal and rating check the real state instead of re-offering Confirmer", () => {
  const actions = source("components/account-actions.tsx");
  assert.match(actions, /else if \(isUncertain\(outcome\)\) await verify\(false\);/);
  assert.match(actions, /\{uncertain \? <><Button variant="ghost" disabled=\{busy\} onClick=\{onClose\}>Fermer<\/Button><Button variant="secondary" pending=\{checking\} onClick=\{\(\) => void verify\(\)\}>Vérifier<\/Button><\/> : <>/);
  for (const check of ["autoSpendCheck", "favoriteCheck"]) assert.match(actions, new RegExp(`check=\\{async \\(held\\) => ${check}\\(`), check);
  assert.match(actions, /onDone=\{done\} check=\{check\} operationKey=\{operationKey\} meta=\{asking\.meta\}/);
  const renewal = source("components/auto-renewal.tsx");
  assert.match(renewal, /if \(isUncertain\(outcome\)\) await resolve\(false\); else setFailure\(outcome\);/);
  assert.match(renewal, /\{uncertain && failure \? <><Button[^\n]*?>Fermer<\/Button><Button[^\n]*?>Vérifier<\/Button><\/>/);
  const rating = source("components/trip-sheet.tsx");
  assert.match(rating, /if \(!isUncertain\(outcome\)\) return setRefused\(outcome\);\n\s+await verify\(false\);/);
  assert.match(rating, /\{operation \? <>\{!sendingHere \? <TextButton onClick=\{onLater\}>Fermer<\/TextButton> : null\}<Button variant="secondary"[^\n]*?>Vérifier<\/Button><\/> : <>/);
});

test("F4: contact and extra time keep their state per account outside the dialog", () => {
  const contact = source("components/contact-support.tsx");
  assert.match(contact, /runOnce\(operations, operationKey, [\s\S]*?\{ keep: true \}\)/);
  assert.match(contact, /onClick=\{\(\) => operation \? setStatus\(true\) : setOpen\(true\)\}/);
  assert.match(contact, /async function writeAgain\(\) \{[\s\S]*?await operations\.clear\(operationKey, operation\.id\);\n\s+if \(typed === sent\.current\) \{ setMessage\(""\);/);
  const via = source("components/via-action.tsx");
  assert.match(via, /const operationKey = digest \? `via:\$\{digest\}:\$\{tripId\}` : null;/);
  assert.match(via, /\{ keep: true, meta: \{ number: station\.number, name: station\.name \} \}/);
  assert.match(via, /\{\(reviewing \|\| held\) && station \?/);
  assert.doesNotMatch(via, /setOpen\(false\); setReviewing\(false\); setFailure\(null\); \} \}\n[^\n]*setFailure\(null\);\s*\}/);
});

test("a booking confirmed by the bookings reread leaves the uncertain message for the booked sheet", () => {
  const bike = source("components/bike-actions.tsx");
  assert.match(bike, /const bookedNow = booking !== null && reserving\?\.status === "uncertain";/);
  assert.match(bike, /if \(bookedNow && reservingKey\) \{ void operations\.clear\([^)]*\); setFailure\(null\); setStep\(\{ kind: "start" \}\);/);
  assert.match(bike, /\{booking \? <p className="bike-action-mine"><BookedUntil endsAt=\{booking\.endsAt\}\/><\/p> : null\}/);
});

test("the README says time alone never frees an uncertain unlock, booking or invite", () => {
  const readme = source("README.md");
  assert.match(readme, /Le temps qui passe ne prouve rien : un déverrouillage incertain reste bloqué jusqu’à ce que la relecture des trajets montre un trajet avec ce vélo/);
  assert.doesNotMatch(readme, /deux minutes après un résultat incertain/);
});

test("book, unlock and rate entries are kept per account, and a held rating offers only Fermer or Vérifier", () => {
  const bike = source("components/bike-actions.tsx");
  assert.match(bike, /const keyOf = \(action: Action\) => digest \? `\$\{action\}:\$\{digest\}:\$\{place\.bikeNumber\}` : null;/);
  assert.doesNotMatch(bike, /`(unlock|book|\$\{action\}):\$\{place\.bikeNumber\}`/);
  const sheet = source("components/trip-sheet.tsx");
  assert.match(sheet, /return digest \? `rate:\$\{digest\}:\$\{tripId\}` : null;/);
  assert.doesNotMatch(sheet, /`rate:\$\{trip\.id\}`/);
  assert.match(sheet, /\{operation \? <>\{!sendingHere \? <TextButton onClick=\{onLater\}>Fermer<\/TextButton> : null\}/);
});

test("coordinates typed after an uncertain change stay in the form once that change is confirmed", () => {
  const actions = source("components/account-actions.tsx");
  assert.match(actions, /onDone\(held\?\.meta \?\? meta\)/);
  assert.match(actions, /if \(!asking\?\.body \|\| sameProfileChange\(saved, asking\.meta\)\) setForm\(null\);\n\s+else setNotice\(EARLIER_SAVED\);\n\s+onSaved\(\);/);
  assert.match(actions, /const draft = form && rebaseDraft\(form\.draft, form\.from, profile\);/);
  assert.match(actions, /if \(state === "different"\) onSaved\(\);/);
});

test("coordinates Vélo’v kept differently are shown in the form once the window is closed", () => {
  const actions = source("components/account-actions.tsx");
  assert.match(actions, /setDiffers\(state === "different" && asking !== null && sameProfileChange\(held\.meta, asking\.meta\)\);/);
  assert.match(actions, /if \(differs && sent && !held\) setForm\(\(current\) => current && \{ draft: dropSent\(rebaseDraft\(current\.draft, current\.from, profile\), sent, profile\), from: profile \}\);/);
  assert.match(actions, /<ConfirmDialog title="Enregistrer les modifications\s\?" onClose=\{closed\}/);
});

test("a booking confirmed by a later check gives no duration, and a bike page names the page it leads back to", () => {
  assert.match(source("components/bike-actions.tsx"), /vous est réservé\$\{sentAt === null \? "" : ` pendant \$\{BOOKING_MINUTES\}\\u00a0minutes`\} à la borne/);
  assert.match(source("components/station-bikes.tsx"), /aria-label=\{backLabel\} autoFocus/);
  assert.match(source("components/stats.tsx"), /<BikeDrawer number=\{bike\} backLabel="Retour aux statistiques"/);
  assert.match(source("components/trip-sheet.tsx"), /<BikeDrawer number=\{trip\.bikeNumber\} backLabel="Retour au trajet"/);
});

test("« Vérifier » that proves nothing says so instead of leaving the window unchanged", () => {
  for (const [file, name] of [["account-actions", "verify"], ["auto-renewal", "resolve"], ["trip-sheet", "verify"]]) {
    const code = source(`components/${file}.tsx`);
    assert.match(code, new RegExp(`async function ${name}\\(asked = true\\)`), file);
    assert.match(code, /else if \(settled\) setUnverified\(asked\);/, file);
    assert.match(code, /unverified \? [^\n]*UNVERIFIED[^\n]*UNCERTAIN/, file);
  }
});

/**
 * Tournament signup page.
 *
 * Collects a name and an email, asks the relay for a Square checkout page, and
 * sends the player there. No card details are handled here or anywhere else in
 * this codebase — Square's own page takes them, which is the point of using a
 * hosted checkout.
 *
 * Credentials are not shown on screen: they are emailed once payment clears,
 * so that what a player can play with matches what they have actually paid for.
 */

import { RELAY_URL, hasRelay, relayEndpoint } from "../game/relay.js";
import { mountCourseBackground } from "../ui/courseBackground.js";
import { setAssetBase } from "../ui/assetBase.js";
import "../ui/styles.css";
import "./signup.css";

setAssetBase("../"); // this entry lives one level under the site root, at /signup/

interface TournamentInfo {
  tournament: { name: string; charity: string; date: string; teeOff: string; contact: string };
  entryFeeCents: number;
  currency: string;
  acceptingSignups: boolean;
  entryMode?: "square" | "manual" | "closed";
  payment?: PaymentInstructions | null;
}

/** How to pay when there is no card processor in the loop. */
interface PaymentInstructions {
  amountCents: number;
  currency: string;
  /** The player's own ID. They must quote it or the money cannot be matched. */
  reference: string | null;
  paypalUrl: string | null;
  etransferEmail: string | null;
  note: string | null;
}

const root = document.getElementById("signup")!;
const bg = document.getElementById("bg");
if (bg) mountCourseBackground(bg);

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100);

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Nothing to sign up to without a relay — say so rather than showing a dead form. */
function renderUnavailable(message: string): void {
  root.replaceChildren();
  const card = el("div", "signup-card");
  card.append(
    el("h1", "signup-title", "Signups are not open"),
    el("p", "signup-note", message),
    Object.assign(el("a", "signup-back", "Back to the game"), { href: "../play/" }),
  );
  root.appendChild(card);
}

/**
 * Registered, now go and pay.
 *
 * The reference is the whole screen. An e-transfer arrives as a name and an
 * amount in someone's bank, and two players called Gordon both sent $25 — the
 * only thing that ties money to an entry is the ID they quote, so it is
 * stated once, large, and repeated in the instruction for each method.
 */
function renderHowToPay(info: TournamentInfo, pay: PaymentInstructions): void {
  root.replaceChildren();
  const card = el("div", "signup-card");
  const amount = money(pay.amountCents, pay.currency);

  card.append(
    el("h1", "signup-title", "You're registered"),
    el("p", "signup-note", `One step left: send ${amount} and quote the reference below.`),
  );

  const refBox = el("div", "pay-reference");
  refBox.append(
    el("span", "pay-reference-label", "YOUR REFERENCE — include this with the payment"),
    el("strong", "pay-reference-value", pay.reference ?? ""),
  );
  card.appendChild(refBox);

  const list = el("ul", "pay-methods");
  if (pay.etransferEmail) {
    const li = el("li");
    li.append(
      el("span", "pay-method-name", "Interac e-transfer"),
      el("span", "pay-method-detail", `Send ${amount} to ${pay.etransferEmail}`),
      el("span", "pay-method-detail", `Put ${pay.reference ?? "your reference"} in the message field.`),
    );
    list.appendChild(li);
  }
  if (pay.paypalUrl) {
    const li = el("li");
    const link = Object.assign(el("a", "pay-method-link", "Pay with PayPal"), {
      href: pay.paypalUrl,
      rel: "noopener noreferrer",
      target: "_blank",
    });
    li.append(
      el("span", "pay-method-name", "PayPal"),
      link,
      el("span", "pay-method-detail", `Add ${pay.reference ?? "your reference"} to the note.`),
    );
    list.appendChild(li);
  }
  card.appendChild(list);

  if (pay.note) card.appendChild(el("p", "signup-note", pay.note));
  card.append(
    el(
      "p",
      "signup-note",
      "Your Player ID and PIN are emailed once we've confirmed the payment — usually the " +
        "same day. You need both to play, so keep an eye on your inbox.",
    ),
    Object.assign(el("a", "signup-back", "Back to the game"), { href: "../play/" }),
  );
  root.appendChild(card);
}

function renderForm(info: TournamentInfo): void {
  root.replaceChildren();
  const { tournament } = info;

  const card = el("div", "signup-card");
  card.append(
    el("p", "signup-eyebrow", "Strategic Titans presents"),
    el("h1", "signup-title", tournament.name),
    el("p", "signup-sub", `Entry ${money(info.entryFeeCents, info.currency)} — supporting ${tournament.charity}`),
  );

  const details = el("dl", "signup-details");
  for (const [label, value] of [
    ["When", tournament.date],
    ["Tee-off", tournament.teeOff],
    ["Format", "18 hands, one round"],
  ]) {
    details.append(el("dt", undefined, label), el("dd", undefined, value));
  }
  card.appendChild(details);

  const form = el("form", "signup-form");
  const nameInput = el("input", "signup-input");
  nameInput.type = "text";
  nameInput.name = "name";
  nameInput.placeholder = "Full name";
  nameInput.autocomplete = "name";
  nameInput.required = true;
  nameInput.maxLength = 60;

  const emailInput = el("input", "signup-input");
  emailInput.type = "email";
  emailInput.name = "email";
  emailInput.placeholder = "Email address";
  emailInput.autocomplete = "email";
  emailInput.required = true;

  const submit = el("button", "signup-submit");
  submit.type = "submit";
  submit.textContent = `Pay ${money(info.entryFeeCents, info.currency)} and enter`;

  const error = el("p", "signup-error");
  error.hidden = true;

  form.append(
    labelled("Your name", nameInput),
    labelled("Your email", emailInput),
    el(
      "p",
      "signup-note",
      "We'll email your Player ID and PIN as soon as your payment clears. You need both to play.",
    ),
    error,
    submit,
  );

  let submitting = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitting) return;
    submitting = true;
    error.hidden = true;
    submit.disabled = true;
    submit.textContent = "Setting up payment…";

    try {
      const res = await fetch(relayEndpoint("/signup"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nameInput.value.trim(), email: emailInput.value.trim() }),
      });
      const body = (await res.json()) as {
        checkoutUrl?: string;
        playerId?: string;
        entryMode?: string;
        payment?: PaymentInstructions;
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? "Something went wrong. Please try again.");

      // Paying by PayPal or e-transfer: there is nowhere to send them, so the
      // instructions are the page. They are registered either way — treating a
      // missing checkout URL as a failure would tell someone their entry had
      // not worked when it had.
      if (body.entryMode === "manual" && body.payment) {
        renderHowToPay(info, body.payment);
        return;
      }

      if (!body.checkoutUrl) throw new Error(body.error ?? "Something went wrong. Please try again.");
      // Square's hosted page takes it from here.
      window.location.href = body.checkoutUrl;
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : "Something went wrong. Please try again.";
      error.hidden = false;
      submit.disabled = false;
      submit.textContent = `Pay ${money(info.entryFeeCents, info.currency)} and enter`;
      submitting = false;
    }
  });

  card.appendChild(form);
  card.appendChild(Object.assign(el("a", "signup-back", "Back to the game"), { href: "../play/" }));
  root.appendChild(card);
}

function labelled(text: string, input: HTMLElement): HTMLElement {
  const wrap = el("label", "signup-field");
  wrap.append(el("span", "signup-label", text), input);
  return wrap;
}

async function main(): Promise<void> {
  if (!hasRelay()) {
    renderUnavailable(
      "This site was built without a tournament server, so entries cannot be taken here yet.",
    );
    return;
  }
  try {
    const res = await fetch(relayEndpoint("/tournament"));
    if (!res.ok) throw new Error(String(res.status));
    const info = (await res.json()) as TournamentInfo;
    if (!info.acceptingSignups) {
      renderUnavailable("Entries are not open yet. Please check back closer to the event.");
      return;
    }
    renderForm(info);
  } catch {
    renderUnavailable(`Could not reach the tournament server (${RELAY_URL}). Please try again shortly.`);
  }
}

void main();

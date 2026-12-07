# Building your own signup page

The signup page can live anywhere — your main site, a landing page, whatever
you build. It talks to two endpoints on the relay and never touches card
details.

The bundled page at `/signup/` is a working reference; copy from it or ignore
it entirely.

## Two ways in, and your page handles both

The relay takes entry money one of two ways, and which one is live is a
server setting, not something your page decides:

| `entryMode` | How it works | Your page does |
|---|---|---|
| `square` | Square's hosted checkout | redirect to `checkoutUrl` |
| `manual` | PayPal or e-transfer, confirmed by an organiser | show the payment instructions it was handed |
| `closed` | neither is configured | show "not open yet" instead of a form |

Write both paths. Switching between them is an environment variable on the
relay, and a page that only knows one will break on the morning somebody
changes it.

## What your page has to do

1. **Ask the relay what the entry costs and how to pay**, so the price on
   your page can never drift from the price actually charged.
2. **Post a name and email.**
3. **Follow whichever path came back** — a redirect, or instructions to show.

Everything after that — confirming payment, minting the PIN, emailing it —
happens without your page's involvement.

## The two endpoints

Base URL is wherever you run the relay, e.g. `https://relay.strategictitans.ca`.

### `GET /tournament`

```json
{
  "tournament": {
    "name": "Strategic Titans Charity Cup",
    "charity": "the Children's Hospital",
    "date": "Saturday 12 October 2026",
    "teeOff": "9:00 AM",
    "contact": "www.strategictitans.ca"
  },
  "entryFeeCents": 2500,
  "currency": "CAD",
  "acceptingSignups": true,
  "entryMode": "manual",
  "payment": {
    "amountCents": 2500,
    "currency": "CAD",
    "reference": null,
    "paypalUrl": "https://paypal.me/strategictitans/25",
    "etransferEmail": "tournament@strategictitans.ca",
    "note": "Put your Player ID in the message field."
  }
}
```

`acceptingSignups` is `false` only when neither payment route is configured.
When it is false, show a "not open yet" message rather than a form that
cannot work.

`payment` is `null` in `square` mode. In `manual` mode it lets you show how
to pay *before* anyone fills the form — `reference` is `null` here because
there is no player to reference yet.

Format the price from `entryFeeCents` and `currency` rather than writing it
into your HTML:

```js
new Intl.NumberFormat(undefined, { style: "currency", currency }).format(entryFeeCents / 100);
```

### `POST /signup`

```json
{ "name": "Gordon Stitt", "email": "gordon@example.com" }
```

In **`square` mode**:

```json
{ "playerId": "GORDONSTITT0001", "checkoutUrl": "https://square.link/u/..." }
```

Send the browser to `checkoutUrl`.

In **`manual` mode** there is no checkout URL, because there is nowhere to
send them:

```json
{
  "playerId": "GORDONSTITT0001",
  "entryMode": "manual",
  "payment": {
    "amountCents": 2500,
    "currency": "CAD",
    "reference": "GORDONSTITT0001",
    "paypalUrl": "https://paypal.me/strategictitans/25",
    "etransferEmail": "tournament@strategictitans.ca",
    "note": "Put your Player ID in the message field."
  }
}
```

Show those instructions. **The `reference` is the important part** — it is
the player's own ID, and the only thing linking money arriving in a bank
account to an entry in the roster. An e-transfer shows up as a name and an
amount, and two players called Gordon both sent $25. Give it room on the
page, and repeat it inside each method's instruction.

> **Do not treat a missing `checkoutUrl` as a failure.** A `200` means the
> player is registered. Branch on `entryMode`, not on which fields happen to
> be present — the obvious-looking `if (!res.ok || !body.checkoutUrl) throw`
> tells someone who has just entered successfully that something went wrong.
> That mistake shipped in the bundled page, which is why it is called out
> here rather than left to be discovered.

Every failure returns `{ "error": "..." }` with a message written for the
player. Show it as-is:

| Status | Means |
|---|---|
| `400` | Name or email failed validation |
| `409` | That email is already registered |
| `429` | Too many attempts from this address |
| `502` | Square could not be reached — they should try again shortly |
| `503` | Signups are not open (no payment route configured) |

A note on `400`: besides the obvious, addresses containing `< > ( ) [ ] \ , ; :`
or `"` are refused. Those characters have a history of confusing RFC 5322
parsers — one advisory delivers mail to a domain the header never named,
which here would be a PIN sent to a stranger. Nobody entering a golf
tournament has a bracket in their email.

## A minimal working page

```html
<form id="signup">
  <input name="name" placeholder="Full name" required maxlength="60" />
  <input name="email" type="email" placeholder="Email address" required />
  <button type="submit">Enter</button>
  <p id="error" hidden></p>
</form>
<div id="howToPay" hidden></div>

<script type="module">
  const RELAY = "https://relay.strategictitans.ca";
  const form = document.getElementById("signup");
  const error = document.getElementById("error");
  const howToPay = document.getElementById("howToPay");
  const button = form.querySelector("button");

  // Price and details come from the relay so they cannot drift.
  const info = await (await fetch(`${RELAY}/tournament`)).json();
  if (!info.acceptingSignups) {
    form.hidden = true;
  } else {
    const price = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: info.currency,
    }).format(info.entryFeeCents / 100);
    button.textContent = info.entryMode === "manual" ? "Enter" : `Pay ${price} and enter`;
  }

  // Built with textContent, never innerHTML: these values come back from a
  // server reflecting what somebody typed into a public form.
  function showPayment(pay) {
    form.hidden = true;
    howToPay.hidden = false;
    const amount = new Intl.NumberFormat(undefined, {
      style: "currency", currency: pay.currency,
    }).format(pay.amountCents / 100);

    const add = (tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      howToPay.appendChild(el);
      return el;
    };
    add("h2", "You're registered");
    add("p", `Send ${amount} and quote this reference:`);
    add("strong", pay.reference);                 // the whole point
    if (pay.etransferEmail) {
      add("p", `Interac e-transfer to ${pay.etransferEmail} — put ${pay.reference} in the message.`);
    }
    if (pay.paypalUrl) {
      const a = add("a", "Pay with PayPal");
      a.href = pay.paypalUrl;
      a.rel = "noopener noreferrer";
      add("p", `Add ${pay.reference} to the note.`);
    }
    if (pay.note) add("p", pay.note);
    add("p", "Your Player ID and PIN are emailed once the payment is confirmed.");
  }

  let submitting = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitting) return;          // a double tap must not create two entries
    submitting = true;
    button.disabled = true;
    error.hidden = true;

    try {
      const res = await fetch(`${RELAY}/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.value.trim(),
          email: form.email.value.trim(),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Something went wrong.");

      // Branch on the mode, not on which fields happen to be present.
      if (body.entryMode === "manual") return showPayment(body.payment);
      if (body.checkoutUrl) return void (window.location.href = body.checkoutUrl);
      throw new Error("Something went wrong.");
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
      submitting = false;
    }
  });
</script>
```

## Settings to get right

**`PLAY_URL`** (on the relay) is where a player lands after paying — the
**game**, not your signup page. In Square mode that return screen shows their
Player ID and PIN, so pointing it anywhere else loses them.

**`VITE_SIGNUP_URL`** (when building the game) is where the game's "Not
entered yet?" links point. Set it to your page:

```bash
VITE_RELAY_URL=https://relay.strategictitans.ca \
VITE_SIGNUP_URL=https://www.strategictitans.ca/tournament-signup \
npm run build
```

**`ALLOWED_ORIGINS`** (on the relay), once your page's home is settled:

```bash
ALLOWED_ORIGINS="https://www.strategictitans.ca,https://strategictitans.ca"
```

Unset, any site may call it — fine while things are moving around, less fine
once they are not. This must list the origin of the **game** too if it is
served from a different domain than your signup page. If both sit behind one
hostname, leave it empty and CORS stops being something that can break.

## What you do not have to build

- Anything touching card details. In Square mode its hosted page takes them
  and they never reach your page, the game, or the relay. In manual mode no
  card details exist at all.
- Generating Player IDs or PINs — the relay mints both.
- Confirming payment. In Square mode a signed webhook does it. In manual mode
  an organiser does it from `/admin`, which is the only place it can happen —
  a bank does not call your server.
- Delivering credentials — emailed, and shown on the return screen.
- Checking whether someone paid before letting them play — `/join` does, and
  an unpaid signup holds no PIN, no deck seed and no session token.

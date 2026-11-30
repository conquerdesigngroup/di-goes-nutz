// Flower pre-orders: bouquet prices, Square checkout links, and the pickup list.
// Prices live here, on the server, so the page can never change what a buyer pays.
import crypto from "node:crypto";
import { square } from "./tickets.js";

export const BOUQUETS = {
  clara: { name: "Clara's Christmas Bouquet", detail: "Carnations", cents: 1500 },
  sugarplum: { name: "Sugar Plum Wishes Bouquet", detail: "Mixed roses and carnations", cents: 2500 },
  nutcracker: { name: "Nutcracker Magic Bouquet", detail: "Roses", cents: 4000 },
};

export const MAX_EACH = 20;
export const ORDER_SOURCE = "DI Goes Nutz Flower Pre-Order";
export const ORDER_KIND = "flowers"; // stored on the Square order so the pickup list can find it
const SQUARE_API = "https://connect.squareup.com/v2";
const SQUARE_VERSION = "2025-01-23";

export async function squarePost(path, body) {
  const res = await fetch(`${SQUARE_API}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.SQUARE_ACCESS_TOKEN}`,
      "Square-Version": SQUARE_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Square ${path} -> ${res.status} ${JSON.stringify(data.errors || data)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

let locationId = process.env.SQUARE_LOCATION_ID || "";
export async function getLocationId() {
  if (locationId) return locationId;
  const { locations = [] } = await square("/locations");
  const loc = locations.find((l) => l.status === "ACTIVE") || locations[0];
  if (!loc) throw new Error("No Square location found");
  locationId = loc.id;
  return locationId;
}

const clean = (s, max) => String(s || "").replace(/\s+/g, " ").trim().slice(0, max);

// Checks the cart and contact details. Returns { order } or { error }.
export function validateOrder(body) {
  const qty = {};
  let count = 0;
  for (const key of Object.keys(BOUQUETS)) {
    const n = Number(body?.items?.[key] || 0);
    if (!Number.isInteger(n) || n < 0 || n > MAX_EACH) return { error: `Pick between 0 and ${MAX_EACH} of each bouquet.` };
    if (n) qty[key] = n;
    count += n;
  }
  if (!count) return { error: "Pick at least one bouquet." };
  const dancer = clean(body.dancer, 120);
  const buyer = clean(body.buyer, 80);
  const email = clean(body.email, 120);
  const phone = clean(body.phone, 30);
  const note = clean(body.note, 200);
  if (!dancer) return { error: "Tell us which dancer the flowers are for." };
  if (!buyer) return { error: "Add your name so we can match you at pickup." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "Add a valid email for your receipt." };
  return { order: { qty, dancer, buyer, email, phone, note } };
}

// Phone must be E.164 for Square's prefill; anything else is simply left off.
function e164(phone) {
  const d = phone.replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return "";
}

export async function createCheckout(order, siteUrl) {
  const location_id = await getLocationId();
  const forLine = `For ${order.dancer} · ordered by ${order.buyer}`;
  const line_items = Object.entries(order.qty).map(([key, n]) => ({
    name: `${BOUQUETS[key].name} (flower pre-order)`,
    variation_name: BOUQUETS[key].detail,
    quantity: String(n),
    base_price_money: { amount: BOUQUETS[key].cents, currency: "USD" },
    note: forLine.slice(0, 2000),
  }));
  const metadata = {
    kind: ORDER_KIND,
    dancer: order.dancer.slice(0, 255),
    buyer: order.buyer.slice(0, 255),
    email: order.email.slice(0, 255),
  };
  if (order.phone) metadata.phone = order.phone.slice(0, 255);
  if (order.note) metadata.note = order.note.slice(0, 255);
  const prefill = { buyer_email: order.email };
  const phone = e164(order.phone);
  if (phone) prefill.buyer_phone_number = phone;

  const body = {
    idempotency_key: crypto.randomUUID(),
    description: "DI Goes Nutz flower pre-order",
    payment_note: `Flowers for ${order.dancer} (pickup at the show)`.slice(0, 500),
    // source.name is what Square's Orders list shows under Source/Channel; without it Square
    // shows the app's name ("DI Goes Nutz Tickets"), which made flower orders look like tickets.
    order: { location_id, reference_id: "DIGN-FLOWERS", source: { name: ORDER_SOURCE }, line_items, metadata },
    checkout_options: {
      allow_tipping: false,
      ask_for_shipping_address: false,
      redirect_url: `${siteUrl}/flowers?ordered=1`,
      // Wallet buttons on Square's page (Apple Pay shows on Apple devices, Google Pay on Chrome/Android).
      accepted_payment_methods: { apple_pay: true, google_pay: true, cash_app_pay: true },
    },
    pre_populated_data: prefill,
  };
  // Square rejects some emails or phones it can't verify (the buyer can type them on Square's page
  // instead), so on a 400 about an optional field, drop that field and try again.
  for (let attempt = 0; ; attempt++) {
    try {
      const { payment_link } = await squarePost("/online-checkout/payment-links", body);
      return payment_link.url;
    } catch (err) {
      if (err.status !== 400 || attempt >= 2) throw err;
      if (body.pre_populated_data && /pre_populated_data|email|phone/i.test(err.message)) delete body.pre_populated_data;
      else if (body.order.source && /source/i.test(err.message)) delete body.order.source;
      else throw err;
      body.idempotency_key = crypto.randomUUID();
    }
  }
}

// Paid flower orders since a date, for the pickup table at the show.
export async function listFlowerOrders(sinceIso = "2026-11-01T00:00:00Z") {
  const location_id = await getLocationId();
  const out = [];
  let cursor;
  do {
    const page = await squarePost("/orders/search", {
      location_ids: [location_id],
      limit: 500,
      cursor,
      query: {
        filter: {
          state_filter: { states: ["OPEN", "COMPLETED"] },
          date_time_filter: { created_at: { start_at: sinceIso } },
        },
        sort: { sort_field: "CREATED_AT", sort_order: "ASC" },
      },
    });
    for (const o of page.orders || []) {
      if (o.metadata?.kind !== ORDER_KIND) continue;
      const paid = (o.tenders || []).length > 0 && !(o.net_amount_due_money?.amount > 0);
      if (!paid) continue;
      const refunded = (o.refunds || []).reduce((n, r) => n + (r.amount_money?.amount || 0), 0);
      out.push({
        id: o.id,
        created_at: o.created_at,
        dancer: o.metadata.dancer || "",
        buyer: o.metadata.buyer || "",
        email: o.metadata.email || "",
        phone: o.metadata.phone || "",
        note: o.metadata.note || "",
        total: (o.total_money?.amount || 0) / 100,
        refunded: refunded / 100,
        items: (o.line_items || []).map((li) => ({ name: li.name.replace(/ \(flower pre-order\)$/, ""), qty: Number(li.quantity) })),
      });
    }
    cursor = page.cursor;
  } while (cursor);
  return out;
}

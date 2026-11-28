// Flower pre-order checkout: checks the cart, then hands back a Square checkout link for it.
import { validateOrder, createCheckout } from "../lib/flowers.js";
import { SHOW } from "../lib/tickets.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  let body = req.body || {};
  if (typeof body === "string") {
    try { body = JSON.parse(body || "{}"); } catch { return res.status(400).json({ error: "Bad request" }); }
  }
  if (process.env.FLOWERS_CLOSED === "1") {
    return res.status(409).json({ error: "Flower pre-orders are closed. You can still buy flowers at the show." });
  }
  const { order, error } = validateOrder(body);
  if (error) return res.status(400).json({ error });
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const siteUrl = host && !/localhost|127\.0\.0\.1/.test(host) ? `https://${host}` : SHOW.siteUrl;
  try {
    const url = await createCheckout(order, siteUrl);
    console.log("flowers checkout", JSON.stringify({ items: order.qty }));
    return res.json({ url });
  } catch (err) {
    console.error("flowers checkout failed", err.message);
    return res.status(502).json({ error: "Checkout is having a moment. Please try again in a minute." });
  }
}

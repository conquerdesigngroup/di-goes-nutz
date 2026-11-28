// Pickup list for the flower table at the show, protected by the same DOOR_PIN as /door.
import crypto from "node:crypto";
import { listFlowerOrders } from "../lib/flowers.js";

function pinOk(pin) {
  const want = process.env.DOOR_PIN || "";
  const a = Buffer.from(String(pin || ""));
  const b = Buffer.from(want);
  return want && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("POST only");
  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  if (!pinOk(body.pin)) return res.status(401).json({ error: "Wrong PIN" });
  try {
    return res.json({ orders: await listFlowerOrders() });
  } catch (err) {
    console.error("flowers list failed", err.message);
    return res.status(502).json({ error: "Couldn't reach Square. Try again." });
  }
}

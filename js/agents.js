// Language on top of vision.
// ASK: preset questions per example, answered by a small text-only LLM reading Mirage's record.
// ACT: Mirage's observations + an instruction go to Needle (Cactus's 35 MB tool-calling model),
//      which returns a schema-valid tool call — pixels to action, fully on device.
import { caption } from "./views.js";

const S = (description, properties, required = Object.keys(properties)) => ({ type: "object", properties, required, ...(description ? {} : {}) });
const tool = (name, description, properties, required) => ({ name, description, parameters: S(null, properties, required) });
const str = (description) => ({ type: "string", ...(description ? { description } : {}) });
const num = (description) => ({ type: "number", ...(description ? { description } : {}) });
const int = (min, max, description) => ({ type: "integer", minimum: min, maximum: max, ...(description ? { description } : {}) });
const bool = (description) => ({ type: "boolean", ...(description ? { description } : {}) });
const en = (values, description) => ({ type: "string", enum: values, ...(description ? { description } : {}) });

export const TOOLS = {
  log_meter_reading: tool("log_meter_reading", "Record a utility meter reading.", { meter: en(["electricity", "water", "gas"]), reading: num("The number shown on the meter.") }),
  set_lights: tool("set_lights", "Switch the lights in a zone on or off.", { zone: str("Room or area."), on: bool() }),
  set_ac: tool("set_ac", "Control an air conditioner.", { on: bool(), temperature_c: int(16, 30) }, ["on"]),
  send_alert: tool("send_alert", "Send an alert to the building or field team.", { severity: en(["info", "warning", "critical"]), message: str() }),
  create_ticket: tool("create_ticket", "Open a maintenance ticket.", { team: en(["facilities", "cleaning", "electrical", "safety", "it"]), summary: str(), priority: en(["low", "medium", "high"]) }),
  record_appliance: tool("record_appliance", "Add an appliance to the energy audit.", { appliance: str(), star_rating: int(1, 5) }),
  schedule_cleaning: tool("schedule_cleaning", "Schedule cleaning for an asset.", { asset: en(["solar panels", "windows", "floor", "sensor"]), urgency: en(["today", "this week", "next month"]) }),
  update_bay: tool("update_bay", "Update the status of an EV charging bay.", { bay: str("Bay name, e.g. left or right."), occupied: bool() }),
  set_purifier: tool("set_purifier", "Control the room air purifier.", { on: bool(), mode: en(["auto", "turbo", "sleep"]) }),
  report_fire: tool("report_fire", "Report an open fire to the pollution control board.", { kind: en(["crop residue", "garbage", "building", "other"]), smoke: en(["light", "heavy"]) }),
  route_bin: tool("route_bin", "Send a waste bin to a processing stream.", { stream: en(["recyclable", "organic", "mixed", "hazardous"]) }),
  log_sighting: tool("log_sighting", "Log an animal sighting from a camera trap.", { species: str(), time: str("Time shown on the image, HH:MM:SS.") }),
  report_violation: tool("report_violation", "Report a site safety violation.", { violation: en(["no helmet", "no vest", "fall hazard"]), workers: int(1, 50) }),
  add_expense: tool("add_expense", "File an expense from a receipt.", { merchant: str(), amount: num(), category: en(["food", "travel", "office", "other"]) }),
  set_reminder: tool("set_reminder", "Set a medication reminder.", { medicine: str(), dose_mg: int(1, 2000), every_hours: int(1, 24) }),
  add_to_shopping_list: tool("add_to_shopping_list", "Add an item to the shopping list.", { item: str(), quantity: int(1, 24) }, ["item"]),
  pick_object: tool("pick_object", "Command the robot arm to pick up one object.", { object: str() }),
  add_bus_stop: tool("add_bus_stop", "Add a bus stop to the transit map.", { name: str(), routes: { type: "array", items: { type: "string" } } }, ["name"]),
  set_handling: tool("set_handling", "Set handling flags for a parcel in the warehouse.", { fragile: bool(), keep_upright: bool() }),
};

/**
 * ACT: "Mirage decides whether, Needle decides how."
 * gate(ctx)    -> { go: bool, why: string }  evidence from Mirage (checks, detections, OCR)
 * request(ctx) -> short direct instruction for Needle (OCR quoted when values are needed)
 * ground       -> optional: a tool argument that must match something Mirage detected
 */
const q = (s) => `"${s}"`;
export const ACT = {
  "elec-meter": { tools: ["log_meter_reading"], gate: (c) => c.hasText ? ok(`OCR read ${q(c.text)}`) : no("no text was read"), request: (c) => `Log the electricity meter reading: ${q(c.text)}` },
  "water-meter": { tools: ["log_meter_reading"], gate: (c) => c.hasText ? ok(`OCR read ${q(c.text)}`) : no("no text was read"), request: (c) => `Log the water meter reading: ${q(c.text)}` },
  "star-label": { tools: ["record_appliance"], gate: (c) => c.hasText ? ok(`OCR read ${q(c.text)}`) : no("no label text"), request: (c) => `Record a refrigerator in the energy audit using its label: ${q(c.text)}` },
  "empty-office": { tools: ["set_lights", "send_alert"], gate: (c) => c.count("person") === 0 ? ok(`0 people detected among ${c.n} objects; lights check = ${c.check("lights")}`) : no(`${c.count("person")} people detected`), request: () => "Turn off the office lights." },
  "ac-window": { tools: ["set_ac", "send_alert"], gate: (c) => c.check("window") === "open" ? ok(`check window = open (${c.p("window")}%)`) : no(`window = ${c.check("window")}`), request: () => "The window is open, so turn off the AC." },
  "solar-dusty": { tools: ["schedule_cleaning"], gate: (c) => c.check("cleaning") === "needed" ? ok(`check cleaning = needed (${c.p("cleaning")}%)`) : no(`cleaning = ${c.check("cleaning")}`), request: () => "Schedule a solar panel cleaning for this week." },
  "ev-charging": { tools: ["update_bay"], gate: (c) => c.check("vehicle") === "car" ? ok(`check vehicle = car (${c.p("vehicle")}%), car box detected`) : no(`vehicle = ${c.check("vehicle")}`), request: () => "Mark the left charging bay as occupied." },
  "aqi-monitor": { tools: ["set_purifier", "send_alert"], gate: (c) => /unhealthy|hazard|\b1\d\d\b|\b[2-9]\d\d\b/i.test(c.text) ? ok(`OCR read ${q(c.text)}`) : no("no high reading found in OCR"), request: (c) => `The air monitor reads ${q(c.text)}. Turn on the air purifier in turbo mode.` },
  "sensor-rig": { tools: ["create_ticket"], gate: (c) => c.hasText ? ok(`OCR read ${q(c.text)}`) : no("no ID text"), request: (c) => `Open a low priority electrical ticket to inspect sensor node ${q(c.text)}.` },
  "stubble-burning": { tools: ["report_fire"], gate: (c) => c.check("fire") === "active fire" || c.count("fire") > 0 ? ok(`check fire = ${c.check("fire")}, ${c.count("fire")} fire + ${c.count("smoke")} smoke detected`) : no("no fire detected"), request: () => "Report a crop residue fire with heavy smoke." },
  "waste-bin": { tools: ["route_bin"], gate: (c) => c.check("stream") ? ok(`check stream = ${c.check("stream")}`) : no(`Mirage abstained on the waste stream (${c.p("-", "stream")}% abstain)`), request: (c) => `Route this bin to ${c.check("stream")} waste.` },
  "camera-trap": { tools: ["log_sighting"], gate: (c) => c.check("animal") && c.check("animal") !== "none" ? ok(`check animal = ${c.check("animal")} (${c.p("animal")}%); OCR ${q(c.text)}`) : no("no animal"), request: (c) => `Log a ${c.check("animal")} sighting at the time stamped on the frame: ${q(c.rows[0] || "")}` },
  "construction-site": { tools: ["report_violation"], gate: (c) => c.check("compliant") === "no" ? ok(`check compliant = no (${c.p("compliant")}%), ${c.count("worker")} workers detected`) : no(`compliant = ${c.check("compliant") ?? "abstained"}`), request: (c) => `Report a no helmet violation for ${c.count("worker")} workers.` },
  "receipt": { tools: ["add_expense"], gate: (c) => c.rows.some((r) => /total/i.test(r)) ? ok(`OCR rows: ${q(c.rows[0])} … ${q(c.rows.find((r) => /^total/i.test(r)) || c.rows.find((r) => /total/i.test(r)))}`) : no("no total line found"), request: (c) => `Add a food expense from ${c.rows[0]}, ${q(c.rows.find((r) => /^total/i.test(r)) || c.rows.find((r) => /total/i.test(r)))}` },
  "medicine": { tools: ["set_reminder"], gate: (c) => c.hasText ? ok(`OCR read ${q(c.text)}`) : no("no label text"), request: (c) => `Set a reminder for this medicine label: ${q(c.text)}` },
  "fridge": { tools: ["add_to_shopping_list"], gate: (c) => c.check("milk") === "absent" ? ok("check milk = absent") : no(`milk check = ${c.check("milk") ?? "abstained"} — nothing to add`), request: () => "Add milk to the shopping list." },
  "robot-table": { tools: ["pick_object"], gate: () => ok("user command"), request: () => "Pick up the apple.", ground: "object" },
  "bus-stop": { tools: ["add_bus_stop"], gate: (c) => c.hasText ? ok(`OCR read ${q(c.text)}`) : no("no sign text"), request: (c) => `Add this bus stop to the transit map: ${q(c.text)}` },
  "parcel": { tools: ["set_handling"], gate: (c) => c.check("fragile") ? ok(`check fragile = ${c.check("fragile")}`) : no(`Mirage abstained on "fragile" (${c.p("-", "fragile")}%) — no flags set`), request: (c) => `Set this parcel as ${c.check("fragile") === "yes" ? "fragile" : "not fragile"} and keep it upright.` },
};
const ok = (why) => ({ go: true, why });
const no = (why) => ({ go: false, why });

/** Evidence object passed to gate/request. */
export function actContext(result, form) {
  const objs = result?.objects || [];
  const rows = textRows(result);
  const text = rows.slice(0, 16).join(" / ");
  const f = form || {};
  return {
    r: result, form: f, rows, text, hasText: text.length > 1, n: objs.length,
    names: new Set(objs.map((o) => o.name.toLowerCase())),
    count: (w) => objs.filter((o) => o.name.toLowerCase().includes(w)).length,
    check: (k) => f[k]?.value ?? null,
    p: (k, field) => {
      if (field) return Math.round((f[field]?.probabilities?.[k] || 0) * 100);
      const v = f[k]; return v?.value != null ? Math.round((v.probabilities?.[v.value] || 0) * 100) : 0;
    },
  };
}

/** Full plan for one example: gate verdict + the Needle request (or null). */
export function actPlan(id, result, form) {
  const a = ACT[id];
  if (!a || !result) return null;
  const c = actContext(result, form);
  const gate = a.gate(c);
  return { gate, request: gate.go ? a.request(c) : null, tools: a.tools.map((n) => TOOLS[n]), ground: a.ground || null, ctx: c };
}

/** Does a Needle call's grounded argument name something Mirage actually detected? */
export function groundCheck(plan, call) {
  if (!plan?.ground || !call) return null;
  const v = String(call.arguments?.[plan.ground] || "").toLowerCase();
  const hit = [...plan.ctx.names].find((n) => n.includes(v) || v.includes(n));
  return hit ? { ok: true, why: `“${v}” matches detected “${hit}”` } : { ok: false, why: `“${v}” is not among Mirage's detections (${[...plan.ctx.names].slice(0, 6).join(", ")}) — blocked` };
}

/** Preset questions per example (the ASK tab). */
export const ASK = {
  "elec-meter": ["What kind of device is on the wall?", "What does the display say?", "Is this indoors?"],
  "star-label": ["How many stars does the label show?", "What text is on the label?", "Where was this photo taken?"],
  "empty-office": ["Is anyone in the office?", "How many monitors are there?", "Are the lights on?"],
  "ac-window": ["Is the window open?", "Is there an air conditioner?", "What room is this?"],
  "kitchen-appliances": ["Which appliances are on the counter?", "Is there a microwave?", "What is the counter made of?"],
  "solar-dusty": ["Are there solar panels?", "Where is this?", "What is the weather like?"],
  "water-meter": ["What digits does the meter show?", "What unit is printed on the dial?", "What is this object?"],
  "ev-charging": ["Is a car parked at the charger?", "What does the sign say?", "What is the weather like?"],
  "brick-kilns": ["What kind of land is this?", "How many cars are there?", "Is this a city?"],
  "aqi-monitor": ["What is the PM2.5 reading?", "Is the air quality healthy?", "What else is on the table?"],
  "sensor-rig": ["What does the label on the box say?", "Where is the device mounted?", "Is it outdoors?"],
  "stubble-burning": ["Is something burning?", "Is there a tractor?", "What is the sky like?"],
  "waste-bin": ["What items are in the bin?", "Is there a bottle?", "Where is the bin?"],
  "camera-trap": ["What animal is in the photo?", "What time was the photo taken?", "Is it day or night?"],
  "traffic-junction": ["How many buses are there?", "How many people are on the street?", "Is there a traffic light?"],
  "parking-aerial": ["How many cars are parked?", "Are there trees?", "What kind of place is this?"],
  "campus-bikes": ["How many bicycles are there?", "Is anyone walking?", "What is the building made of?"],
  "bus-stop": ["What is the name of the stop?", "Which bus routes stop here?", "Is this in a city?"],
  "dashboard": ["Where is this?", "What gauges are visible?", "Is it dark?"],
  "receipt": ["What is the total?", "Which cafe is this from?", "Who was the server?"],
  "paris-sign": ["Which street is this?", "What is the name of the cafe?", "Is it busy?"],
  "polish-bakery": ["What kind of shop is this?", "What does the sign say?", "Are there bicycles?"],
  "bookshelf": ["How many books are there?", "Is there a plant?", "What titles can you read?"],
  "whiteboard": ["What does the whiteboard say?", "What course is mentioned?", "Is this a classroom?"],
  "grocery-shelf": ["What prices can you see?", "How many price tags are there?", "What kind of store is this?"],
  "parcel": ["Is the parcel fragile?", "What is written on the box?", "Where is the box?"],
  "robot-table": ["What objects are on the table?", "Is there an apple?", "Where is the remote?"],
  "fridge": ["Is there milk in the fridge?", "What brand names can you read?", "How many bottles are there?"],
  "living-room": ["What is on the rug?", "What colour is the sofa?", "Is there a plant?"],
  "dog-park": ["What animal is in the photo?", "What is the woman doing?", "Where is this?"],
  "construction-site": ["How many workers are there?", "Are they wearing helmets?", "What kind of place is this?"],
  "medicine": ["What medicine is this?", "What is the dose?", "How often should it be taken?"],
};

/** OCR grouped into rows (same baseline) in reading order: ["BLUE TOKAI CAFE", "TOTAL 412.00", ...]. */
export function textRows(result) {
  const t = (result?.text || []).filter((x) => x.string && x.string.trim().length > 1 && /[A-Za-z0-9]/.test(x.string) && x.bbox);
  const items = t.map((x) => ({ s: x.string.trim(), x: x.bbox[0], y: (x.bbox[1] + x.bbox[3]) / 2, h: Math.max(8, x.bbox[3] - x.bbox[1]) })).sort((a, b) => a.y - b.y);
  const rows = [];
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.y - it.y) < Math.min(r.h, it.h) * 0.6);
    if (row) { row.items.push(it); row.y = (row.y + it.y) / 2; } else rows.push({ y: it.y, h: it.h, items: [it] });
  }
  return rows.sort((a, b) => a.y - b.y).map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(" "));
}
export const readingOrder = textRows;

export const actTools = (id) => (ACT[id]?.tools || []).map((n) => TOOLS[n]);
export const hasAct = (id) => !!ACT[id];

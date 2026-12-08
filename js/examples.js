// The example gallery. Every image is AI-generated (Gemini image model) for this demo;
// every result shown on the page is produced by the real 2-bit Mirage model, either
// pre-computed in a browser ("baked") or re-run live on your device.
//
// form: an ordered decision form passed to cactus_describe as options.form.
//   enum     -> {"enum": [...]}
//   count    -> {"type": "integer", "minimum": a, "maximum": b}
//   text     -> {"type": "string"}
//   linkBox  -> the page links the chosen enum value to the best matching detected box
//              (the engine has x-source box fields, but this demo matches client-side)

export const CATEGORIES = {
  energy: { label: "Energy & buildings", color: "var(--c-energy)" },
  air: { label: "Air & environment", color: "var(--c-air)" },
  mobility: { label: "Mobility & cities", color: "var(--c-mobility)" },
  read: { label: "Reading the world", color: "var(--c-read)" },
  robots: { label: "Robots & homes", color: "var(--c-robots)" },
  safety: { label: "Safety & access", color: "var(--c-safety)" },
};

export const SKILLS = {
  describe: "Describe",
  detect: "Detect",
  segment: "Segment",
  ocr: "Read text",
  count: "Count",
  decide: "Decide",
  relate: "Relate",
  multilingual: "Multilingual",
  ask: "Ask (LLM)",
  act: "Act (tool calls)",
};

export const EXAMPLES = [
  // ---------- Energy & buildings (sustainability lab) ----------
  {
    id: "elec-meter", cat: "energy", lab: true,
    title: "Read the electricity meter",
    story: "Meter readings are still collected by a person with a clipboard in much of India. A 22 MB model on a cheap phone can read the LCD, attach the box, and file the kWh value straight into a billing or NILM dataset.",
    skills: ["ocr", "decide"],
    form: { display: { enum: ["digital LCD", "analog dial", "not a meter"] } },
  },
  {
    id: "star-label", cat: "energy", lab: true,
    title: "BEE star label → efficiency audit",
    story: "Appliance star labels encode rated consumption. Snap the label, read the star count and units/year, and you have the metadata an appliance-level energy audit needs.",
    skills: ["ocr", "count", "decide"],
    form: { stars: { type: "integer", minimum: 1, maximum: 5 }, appliance: { enum: ["refrigerator", "air conditioner", "washing machine", "television", "other"] } },
  },
  {
    id: "empty-office", cat: "energy", lab: true,
    title: "Lights on, nobody home",
    story: "Building energy waste is often visible: lit floors and awake monitors after hours. A camera-side model can flag the room as unoccupied with lights on, without ever sending video off the device.",
    skills: ["describe", "count", "decide"],
    form: { occupied: { enum: ["yes", "no"] }, lights: { enum: ["on", "off"] }, monitors_on: { type: "integer", minimum: 0, maximum: 30 } },
  },
  {
    id: "ac-window", cat: "energy", lab: true,
    title: "AC running, window open",
    story: "One of the simplest thermal-comfort wastes to spot. Read the set-point from the AC display and check whether the window is open — a privacy-preserving smart-building nudge.",
    skills: ["ocr", "decide", "relate"],
    form: { window: { enum: ["open", "closed"] } },
  },
  {
    id: "kitchen-appliances", cat: "energy", lab: true,
    title: "Appliance inventory for NILM",
    story: "Non-intrusive load monitoring needs to know which appliances exist in a home. One photo of the counter gives boxes, masks and names of every load — ground-truth metadata for disaggregation.",
    skills: ["detect", "segment", "describe"],
    form: { heating_appliances: { type: "integer", minimum: 0, maximum: 10 } },
  },
  {
    id: "solar-dusty", cat: "energy", lab: true,
    title: "Do these panels need cleaning?",
    story: "Soiling can cost rooftop PV a large share of its output in dusty cities. A drone or rooftop camera can make the call locally and schedule a cleaning crew.",
    skills: ["describe", "decide"],
    form: { cleaning: { enum: ["needed", "not needed"] }, soiling: { enum: ["light", "moderate", "heavy"] } },
  },
  {
    id: "water-meter", cat: "energy", lab: true,
    title: "Water meter odometer",
    story: "Mechanical odometer digits are a classic OCR stress-test: curved, wet, low-contrast. Mirage's CTC reader works on Latin text crops; here it tries the digits.",
    skills: ["ocr"],
    },
  {
    id: "ev-charging", cat: "energy", lab: true,
    title: "Is the EV bay free?",
    story: "Charger occupancy is a cheap signal for demand-response and campus EV planning. Ask a yes/no and get a box for the car the decision is about.",
    skills: ["detect", "decide", "ocr"],
    form: { bays_occupied: { type: "integer", minimum: 0, maximum: 4 }, vehicle: { enum: ["car", "scooter", "none"] } }, linkBox: "vehicle",
  },

  // ---------- Air & environment ----------
  {
    id: "brick-kilns", cat: "air", lab: true,
    title: "Brick kilns from orbit",
    story: "Brick kilns are a major, poorly-inventoried source of air pollution across the Indo-Gangetic plain. Counting them in satellite tiles at the edge is a first pass at a compliance map.",
    skills: ["detect", "count", "decide"],
    form: { kilns: { type: "integer", minimum: 0, maximum: 20 }, land_use: { enum: ["farmland", "urban", "forest", "water"] } },
  },
  {
    id: "aqi-monitor", cat: "air", lab: true,
    title: "Read a PM2.5 monitor",
    story: "Consumer air-quality monitors don't expose an API. A phone pointed at the screen turns a display into a data stream for a crowdsourced pollution map.",
    skills: ["ocr", "decide"],
    form: { air_quality: { enum: ["good", "moderate", "unhealthy", "hazardous"] } },
  },
  {
    id: "sensor-rig", cat: "air", lab: true,
    title: "Field-audit a sensor node",
    story: "Low-cost sensor networks drift and break. Field photos of each node, auto-tagged with its ID and condition, make maintenance logs searchable.",
    skills: ["ocr", "describe", "decide"],
    form: { solar_panel: { enum: ["present", "missing"] } },
  },
  {
    id: "stubble-burning", cat: "air", lab: true,
    title: "Stubble burning, on the ground",
    story: "Crop-residue fires drive North India's winter smog. Satellites see the plume; a ground camera can confirm the fire and the vehicle nearby.",
    skills: ["describe", "decide", "detect"],
    form: { fire: { enum: ["active fire", "smoke only", "no fire"] }, vehicles: { type: "integer", minimum: 0, maximum: 10 } },
  },
  {
    id: "waste-bin", cat: "air",
    title: "Sort the bin",
    story: "Waste segregation at source is the hardest part of recycling. Name every item, outline it, and decide which stream the bin belongs to.",
    skills: ["detect", "segment", "decide"],
    form: { stream: { enum: ["recyclable", "organic", "mixed"] }, overflowing: { enum: ["yes", "no"] } },
  },
  {
    id: "camera-trap", cat: "air",
    title: "Camera-trap triage",
    story: "Camera traps produce millions of mostly-empty frames. An on-device filter can discard blanks and tag species before the SD card is ever pulled.",
    skills: ["describe", "decide", "ocr"],
    form: { animal: { enum: ["nilgai", "leopard", "dog", "human", "none"] } }, linkBox: "animal",
  },

  // ---------- Mobility & cities ----------
  {
    id: "traffic-junction", cat: "mobility",
    title: "Count a busy junction",
    story: "Traffic composition (autos vs. buses vs. two-wheelers) drives emission inventories. Count and classify from a pole camera, keep the pixels local.",
    skills: ["detect", "count", "segment"],
    form: { buses: { type: "integer", minimum: 0, maximum: 10 }, auto_rickshaws: { type: "integer", minimum: 0, maximum: 20 }, congestion: { enum: ["free flow", "slow", "jammed"] } },
  },
  {
    id: "parking-aerial", cat: "mobility",
    title: "Free parking spaces",
    story: "A drone or rooftop camera over a lot: how many cars, how many gaps?",
    skills: ["detect", "count"],
    form: { cars: { type: "integer", minimum: 0, maximum: 30 } },
  },
  {
    id: "campus-bikes", cat: "mobility", lab: true,
    title: "Campus bike-share stand",
    story: "How full is the stand right now? A single integer per camera, every minute, is a bike-share rebalancing signal.",
    skills: ["count", "detect", "relate"],
    form: { bicycles: { type: "integer", minimum: 0, maximum: 20 } },
  },
  {
    id: "bus-stop", cat: "mobility", lab: true,
    title: "Bus-stop sign, rural Gujarat",
    story: "Mapping informal transit means reading thousands of signs. Mirage reads the Latin script (route numbers, the stop name) — and honestly ignores the Gujarati, which is outside its 306-character set.",
    skills: ["ocr"],
    },
  {
    id: "dashboard", cat: "mobility",
    title: "Which warning light is on?",
    story: "A dashcam pointed inward can turn the cluster into data for fleet maintenance.",
    skills: ["describe", "decide"],
    form: { fuel: { enum: ["empty", "low", "half", "full"] }, warning_lights: { type: "integer", minimum: 0, maximum: 6 } },
  },

  // ---------- Reading the world ----------
  {
    id: "receipt", cat: "read",
    title: "Expense a receipt",
    story: "Classic document capture: find the merchant, the line items and the total. Everything runs in your browser tab.",
    skills: ["ocr", "decide"],
    form: { merchant_type: { enum: ["cafe", "grocery", "fuel", "pharmacy"] } },
  },
  {
    id: "paris-sign", cat: "read",
    title: "Accents: Rue de Rivoli",
    story: "The 306-character Latin set covers French accents, so CAFÉ should come back with its É — and the description can be asked for in French.",
    skills: ["ocr", "multilingual"], language: "fr",
    },
  {
    id: "polish-bakery", cat: "read",
    title: "Polish diacritics: ŚWIEŻE",
    story: "Latin Extended-A (Ś, Ż, Ł…) is in the reader's alphabet. A test of whether the 2-bit model keeps the diacritics — with a Polish description.",
    skills: ["ocr", "multilingual"], language: "pl",
    form: { shop: { enum: ["bakery", "butcher", "pharmacy", "bookshop"] } },
  },
  {
    id: "bookshelf", cat: "read",
    title: "Catalogue a shelf",
    story: "Rotated spines are hard for a horizontal-line reader. A good place to see where the OCR breaks.",
    skills: ["ocr", "detect", "count"],
    form: { books: { type: "integer", minimum: 0, maximum: 20 } },
  },
  {
    id: "whiteboard", cat: "read", lab: true,
    title: "Snap the whiteboard",
    story: "Lecture capture for a CS course: read the handwritten announcement. Handwriting is outside the training distribution; the result shows how far print-trained OCR gets.",
    skills: ["ocr", "describe"],
    },
  {
    id: "grocery-shelf", cat: "read",
    title: "Shelf audit & price tags",
    story: "Planogram compliance and price checks: count the products and read the ₹ tags. (₹ is not in the 306-character set, so watch what happens to it.)",
    skills: ["count", "ocr", "detect"],
    form: { price_tags: { type: "integer", minimum: 0, maximum: 20 }, product: { enum: ["cereal", "detergent", "snacks", "beverages"] } },
  },
  {
    id: "parcel", cat: "read",
    title: "Handle with care",
    story: "A warehouse robot needs to know which way is up and whether the parcel is fragile — read the labels, then decide.",
    skills: ["ocr", "decide", "detect"],
    form: { fragile: { enum: ["yes", "no"] }, upright: { enum: ["yes", "no"] } },
  },

  // ---------- Robots & homes ----------
  {
    id: "robot-table", cat: "robots",
    title: "Pick the red thing",
    story: "A robot arm asks: which object should I grasp, and where is it? The decision form returns the choice plus a box linked to it — an action target in one pass.",
    skills: ["detect", "segment", "decide"],
    form: { target: { enum: ["mug", "apple", "scissors", "sponge", "remote"] } }, linkBox: "target",
    keywords: ["apple"],
  },
  {
    id: "fridge", cat: "robots",
    title: "What's in the fridge?",
    story: "Pantry inventory for food-waste reduction: list items with boxes, then ask whether milk is still there.",
    skills: ["detect", "describe", "decide"],
    form: { milk: { enum: ["present", "absent"] }, eggs: { enum: ["present", "absent"] } },
  },
  {
    id: "living-room", cat: "robots",
    title: "A scene graph of a room",
    story: "Scene, objects, attributes and the relations between them (laptop on table, lamp next to sofa) — the structured record a home robot or an LLM can reason over.",
    skills: ["describe", "relate", "segment"],
    form: { room: { enum: ["living room", "kitchen", "bedroom", "office"] } },
  },
  {
    id: "dog-park", cat: "robots",
    title: "Dog, ball, owner",
    story: "Events and relations: the dog is carrying the ball, the person is holding a leash. A good test of the relation and event sections.",
    skills: ["relate", "describe", "segment"], language: "de",
    form: { dog_has_ball: { enum: ["yes", "no"] } },
  },

  // ---------- Safety & access ----------
  {
    id: "construction-site", cat: "safety",
    title: "Hard-hat compliance",
    story: "Count workers and helmets; flag a violation without streaming site video to the cloud.",
    skills: ["count", "detect", "decide"],
    form: { workers: { type: "integer", minimum: 0, maximum: 15 }, helmets: { type: "integer", minimum: 0, maximum: 15 }, compliant: { enum: ["yes", "no"] } },
  },
  {
    id: "medicine", cat: "safety",
    title: "Read my medicine label",
    story: "Accessibility: a blind or low-vision user points a phone at a bottle and hears the drug, the dose and the instructions — no network needed.",
    skills: ["ocr", "describe", "decide"],
    form: { dose_mg: { enum: ["250", "325", "400", "500", "650", "1000"] } },
  },
];

export const byId = Object.fromEntries(EXAMPLES.map((e) => [e.id, e]));

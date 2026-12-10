import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MembershipPopup,
  type PopupVariant,
  isInvitationDismissed,
  persistInvitationDismissal,
} from "./components/MembershipPopup";
import { Button, Emblem } from "./components/ui";
import { Admin } from "./components/Admin";
import { supabase } from "./lib/supabase";
import type { User } from "@supabase/supabase-js";

type View =
  | "home"
  | "order"
  | "philosophy"
  | "archives"
  | "legacy"
  | "membership"
  | "login"
  | "register"
  | "dashboard"
  | "admin";

type DashboardView = "overview" | "community" | "archives" | "circles" | "events" | "deposits";

const principles = [
  [
    "01",
    "Knowledge Over Ignorance",
    "The examined life is the first threshold. We pursue evidence, history, and difficult ideas without fear.",
  ],
  [
    "02",
    "Freedom Over Blind Obedience",
    "No doctrine is beyond question. Sovereignty of mind is the foundation of an enlightened society.",
  ],
  [
    "03",
    "Discipline Over Weakness",
    "Freedom without mastery is merely impulse. Practice transforms intention into lasting power.",
  ],
  [
    "04",
    "Equality of Intellect & Opportunity",
    "Rank is earned through contribution and integrity, never inherited through circumstance.",
  ],
  [
    "05",
    "Independent Thought",
    "Illumination begins when borrowed certainty ends and the individual learns to see clearly.",
  ],
];

const archiveItems = [
  {
    code: "MS · 1776",
    title: "On the Perfectibility of Mind",
    author: "A. Weishaupt",
    tag: "Enlightenment",
  },
  {
    code: "VOL · VII",
    title: "The Morning Star Codex",
    author: "Anonymous",
    tag: "Luciferian Studies",
  },
  {
    code: "ARC · 041",
    title: "Geometry of the Heavens",
    author: "M. Ficino",
    tag: "Ancient Philosophy",
  },
  {
    code: "FOL · 1892",
    title: "The Serpent & the Lantern",
    author: "E. V. Marlowe",
    tag: "Symbolism",
  },
];

const USD_TO_KSH = 129.5;

function usdToKsh(usd: number): number {
  return Math.round(usd * USD_TO_KSH);
}

function formatKsh(ksh: number): string {
  return `KSH ${ksh.toLocaleString("en-KE")}`;
}

function normalizeKenyanPhone(raw: string): string | null {
  const digits = raw.replace(/[\s\-()+]/g, "");
  if (/^254(7|1)\d{8}$/.test(digits)) return digits;
  if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

type StkPushResult = {
  ok: boolean;
  status?: "pending" | "completed" | "failed" | "cancelled";
  saved?: boolean;
  retryable?: boolean;
  reference?: string;
  phoneNumber?: string;
  amountKsh?: number;
  accountReference?: string;
  checkoutRequestId?: string;
  depositId?: string;
  applicationId?: string | null;
  receipt?: string | null;
  message?: string;
  error?: string;
};

type StkPushParams = {
  phoneNumber: string;
  amountKsh: number;
  accountReference: string;
  transactionDesc: string;
  productType: "membership" | "archive";
  productName: string;
  customerEmail?: string;
  application?: {
    fullName: string;
    email: string;
    username: string;
    country: string;
    introduction: string;
    tier: string;
  };
};

type PendingMpesaPayment = {
  reference: string;
  params: StkPushParams;
};

function paymentBody(params: StkPushParams) {
  return {
    phoneNumber: params.phoneNumber,
    amount: params.amountKsh,
    accountReference: params.accountReference,
    transactionDesc: params.transactionDesc,
    productType: params.productType,
    productName: params.productName,
    customerEmail: params.customerEmail,
    application: params.application,
  };
}

async function readPaymentResponse(response: Response): Promise<StkPushResult> {
  try {
    return (await response.json()) as StkPushResult;
  } catch {
    return { ok: false, error: "The payment service returned an invalid response." };
  }
}

async function createMpesaStkPush(params: StkPushParams): Promise<StkPushResult> {
  let response: Response;
  try {
    response = await fetch("/api/mpesa/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(paymentBody(params)),
    });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Unable to reach the payment service.",
    };
  }
  const payload = await readPaymentResponse(response);
  if (!response.ok || !payload.ok) {
    return {
      ok: false,
      error: payload.error || `M-Pesa request failed (HTTP ${response.status}).`,
    };
  }
  return payload;
}

async function checkMpesaPaymentStatus(
  params: StkPushParams,
  reference: string,
): Promise<StkPushResult> {
  let accessToken: string | undefined;
  try {
    const { data, error } = supabase
      ? await supabase.auth.getSession()
      : { data: { session: null }, error: null };
    if (error) {
      return {
        ok: false,
        status: "pending",
        error: `Unable to read your session: ${error.message}`,
      };
    }
    accessToken = data.session?.access_token;
  } catch (error) {
    return {
      ok: false,
      status: "pending",
      error: error instanceof Error ? error.message : "Unable to read your session.",
    };
  }

  let response: Response;
  try {
    response = await fetch(`/api/mpesa/status?reference=${encodeURIComponent(reference)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...paymentBody(params), accessToken }),
    });
  } catch (error) {
    return {
      ok: false,
      status: "pending",
      reference,
      error: error instanceof Error ? error.message : "Unable to check payment status.",
    };
  }

  const payload = await readPaymentResponse(response);
  if (!response.ok || !payload.ok) {
    return {
      ...payload,
      ok: false,
      status: payload.status ?? "pending",
      reference,
      error: payload.error || `Payment status check failed (HTTP ${response.status}).`,
    };
  }
  return { ...payload, reference };
}

async function pollMpesaPayment(
  pending: PendingMpesaPayment,
  onUpdate: (result: StkPushResult) => void,
): Promise<StkPushResult> {
  const checkoutDetails: Partial<StkPushResult> = {
    reference: pending.reference,
    checkoutRequestId: pending.reference,
    phoneNumber: pending.params.phoneNumber,
    amountKsh: pending.params.amountKsh,
    accountReference: pending.params.accountReference,
  };
  let latest: StkPushResult = {
    ok: true,
    status: "pending",
    ...checkoutDetails,
    message: "Complete the STK Push prompt and keep this page open until payment is confirmed.",
  };

  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 3000));
    const result = {
      ...checkoutDetails,
      ...(await checkMpesaPaymentStatus(pending.params, pending.reference)),
    };
    onUpdate(result);
    if (result.status === "completed" && result.saved) return result;
    if (result.status === "failed" || result.status === "cancelled") return result;
    if (result.status === "completed" && result.retryable === false) return result;
    if (!result.ok && result.status !== "completed") {
      return {
        ...latest,
        error: result.error || "Unable to check payment status. You can try again.",
      };
    }
    latest = result;
  }

  if (latest.status === "completed" && !latest.saved) {
    return {
      ...latest,
      ok: false,
      error:
        latest.error ||
        "Payment is complete, but records are not saved yet. Keep the reference and retry the status check.",
    };
  }
  return {
    ...latest,
    ok: true,
    status: "pending",
    message:
      "Payment is still pending. Keep this page open; complete the phone prompt and check status again.",
  };
}

const tiers = [
  {
    name: "The Seeker",
    price: "$13.33",
    usd: 13.33,
    mark: "I",
    copy: "For those approaching the first threshold.",
    benefits: ["Curated reading room", "Public colloquia", "Monthly dispatch"],
  },
  {
    name: "The Initiate",
    price: "$49.99",
    usd: 49.99,
    mark: "III",
    copy: "For minds prepared to enter the discourse.",
    benefits: ["Full archive access", "Private discussions", "Quarterly salons"],
  },
  {
    name: "The Inner Circle",
    price: "$149.99",
    usd: 149.99,
    mark: "VII",
    copy: "The highest chamber of the living order.",
    benefits: ["Restricted manuscripts", "Council gatherings", "Personal archivist"],
    featured: true,
  },
];

const ranks = [
  ["I", "The Outsider", "Observes from beyond the threshold."],
  ["II", "The Seeker", "Begins the pursuit of hidden knowledge."],
  ["III", "The Initiate", "Enters the formal study of the Order."],
  ["IV", "The Adept", "Demonstrates mastery and discipline."],
  ["V", "The Enlightened", "Guides discourse and new initiates."],
  ["VI", "The Keeper", "Preserves the Circle’s living archives."],
  ["VII", "The Eternal", "Steward of tradition and the future."],
];

const legacyMembers = [
  {
    name: "Alexander Voss",
    rank: "The Eternal",
    profession: "International Investment Magnate",
    country: "Switzerland",
    city: "Zürich",
    joined: "2008",
    id: "OLA–0088–VII",
    company: "Voss Meridian Group",
    founded: "2011",
    valuation: "$18.4B",
    summary:
      "Founded a fictional multinational investment group with interests across four continents.",
    philosophy: "Clarity is the rarest form of wealth; acquire it before all else.",
  },
  {
    name: "Sebastian Blackwood",
    rank: "The Keeper",
    profession: "Real Estate Developer",
    country: "United Kingdom",
    city: "London",
    joined: "2010",
    id: "OLA–0142–VI",
    company: "Blackwood & Vale",
    founded: "2012",
    valuation: "$9.7B",
    summary: "Developed landmark fictional residential and commercial properties across Europe.",
    philosophy: "A building is an argument made permanent in stone.",
  },
  {
    name: "Dominic Laurent",
    rank: "The Enlightened",
    profession: "Technology Entrepreneur",
    country: "France",
    city: "Paris",
    joined: "2013",
    id: "OLA–0291–V",
    company: "Lumen Neural Systems",
    founded: "2014",
    valuation: "$12.1B",
    summary: "Built a fictional artificial intelligence company focused on scientific discovery.",
    philosophy: "The future belongs to those willing to interrogate the impossible.",
  },
  {
    name: "Victoria Ashford",
    rank: "The Keeper",
    profession: "Luxury Brand Executive",
    country: "United States",
    city: "New York",
    joined: "2009",
    id: "OLA–0107–VI",
    company: "Maison Ashford",
    founded: "2010",
    valuation: "$6.8B",
    summary: "Established an internationally recognized fictional fashion and luxury house.",
    philosophy: "Taste is discipline made visible.",
  },
  {
    name: "Marcus Sterling",
    rank: "The Eternal",
    profession: "Financial Strategist",
    country: "United Arab Emirates",
    city: "Dubai",
    joined: "2007",
    id: "OLA–0063–VII",
    company: "Sterling Arc Advisory",
    founded: "2009",
    valuation: "$14.2B",
    summary: "Established a fictional international consultancy advising visionary institutions.",
    philosophy: "Risk is not danger. It is information awaiting interpretation.",
  },
  {
    name: "Isabella Moretti",
    rank: "The Enlightened",
    profession: "Architect & Property Investor",
    country: "Italy",
    city: "Florence",
    joined: "2012",
    id: "OLA–0254–V",
    company: "Moretti Atelier",
    founded: "2013",
    valuation: "$4.9B",
    summary:
      "Designed fictional architectural developments and private estates across the Mediterranean.",
    philosophy: "We shape space, and in return space shapes our ambition.",
  },
  {
    name: "Adrian Cross",
    rank: "The Adept",
    profession: "Media Entrepreneur",
    country: "Canada",
    city: "Vancouver",
    joined: "2017",
    id: "OLA–0521–IV",
    company: "Cross Meridian Studios",
    founded: "2018",
    valuation: "$3.6B",
    summary: "Founded a fictional international production company devoted to independent voices.",
    philosophy: "Narrative is the architecture of collective memory.",
  },
  {
    name: "Nathaniel Crowe",
    rank: "The Keeper",
    profession: "Industrial Entrepreneur",
    country: "Germany",
    city: "Berlin",
    joined: "2006",
    id: "OLA–0041–VI",
    company: "Crowe Industrial Werke",
    founded: "2008",
    valuation: "$11.5B",
    summary: "Built a fictional engineering and advanced manufacturing enterprise.",
    philosophy: "Precision is respect—for material, for time, and for consequence.",
  },
];

const legacyVehicles = [
  [
    "Rolls-Royce Phantom",
    "Alexander Voss",
    "2024",
    "A bespoke midnight commission defined by silence and restraint.",
  ],
  [
    "Mercedes-Maybach S-Class",
    "Sebastian Blackwood",
    "2025",
    "A private saloon appointed in charcoal leather and pale oak.",
  ],
  [
    "Bentley Continental GT",
    "Dominic Laurent",
    "2024",
    "Grand touring craftsmanship finished in deep burgundy.",
  ],
  [
    "Lamborghini Revuelto",
    "Victoria Ashford",
    "2025",
    "A sculptural hybrid commissioned to mirror a couture silhouette.",
  ],
  [
    "Ferrari SF90",
    "Marcus Sterling",
    "2023",
    "Performance engineering selected for its uncompromising focus.",
  ],
  [
    "Porsche 911 Turbo S",
    "Isabella Moretti",
    "2024",
    "A precise daily study in proportion and enduring design.",
  ],
  [
    "Range Rover SV",
    "Adrian Cross",
    "2025",
    "A discreet long-distance retreat for remote productions.",
  ],
  [
    "Bugatti Chiron",
    "Nathaniel Crowe",
    "2022",
    "A mechanical landmark held as an example of industrial artistry.",
  ],
];

const legacyProperties = [
  [
    "Aurum Alpine House",
    "Alexander Voss",
    "Zürich, Switzerland",
    "Glass alpine estate",
    "7 bedrooms",
    "$42M",
  ],
  [
    "No. XVII Belgrave",
    "Sebastian Blackwood",
    "London, United Kingdom",
    "Georgian townhouse",
    "6 bedrooms",
    "$31M",
  ],
  [
    "L’Observatoire",
    "Dominic Laurent",
    "Paris, France",
    "Contemporary penthouse",
    "4 bedrooms",
    "$24M",
  ],
  [
    "Ashford House",
    "Victoria Ashford",
    "Malibu, United States",
    "Brutalist coastal villa",
    "8 bedrooms",
    "$38M",
  ],
  ["The Meridian", "Marcus Sterling", "Dubai, UAE", "Waterfront residence", "9 bedrooms", "$51M"],
  [
    "Villa Ombra",
    "Isabella Moretti",
    "Florence, Italy",
    "Restored stone palazzo",
    "10 bedrooms",
    "$29M",
  ],
  [
    "Cedar Glass Compound",
    "Adrian Cross",
    "Vancouver, Canada",
    "Forest modernist estate",
    "6 bedrooms",
    "$18M",
  ],
  [
    "Werkhaus 41",
    "Nathaniel Crowe",
    "Berlin, Germany",
    "Industrial loft residence",
    "5 bedrooms",
    "$16M",
  ],
];

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="brand">
      <Emblem small />
      {!compact && (
        <div>
          <strong>The Luciferian Circle</strong>
          <span>An Illuminati Sub-Branch</span>
        </div>
      )}
    </div>
  );
}

function Header({ view, go }: { view: View; go: (v: View) => void }) {
  const [open, setOpen] = useState(false);
  const links: [View, string][] = [
    ["home", "Home"],
    ["order", "The Order"],
    ["philosophy", "Philosophy"],
    ["archives", "The Archives"],
    ["legacy", "The Legacy"],
    ["membership", "Membership"],
  ];
  return (
    <header className="topbar">
      <button className="brand-button" onClick={() => go("home")}>
        <Brand />
      </button>
      <nav className={open ? "nav open" : "nav"}>
        {links.map(([key, label]) => (
          <button
            className={view === key ? "active" : ""}
            onClick={() => {
              go(key);
              setOpen(false);
            }}
            key={key}
          >
            {label}
          </button>
        ))}
      </nav>
      <button className="login-link" onClick={() => go("login")}>
        Member login <span>↗</span>
      </button>
      <button className="menu" onClick={() => setOpen(!open)} aria-label="Open menu">
        <i />
        <i />
      </button>
    </header>
  );
}

function SectionTitle({ eyebrow, title, copy }: { eyebrow: string; title: string; copy?: string }) {
  return (
    <div className="section-title">
      <span className="eyebrow">{eyebrow}</span>
      <h2>{title}</h2>
      {copy && <p>{copy}</p>}
    </div>
  );
}

function MpesaCheckoutSummary({
  itemLabel,
  usdAmount,
  phone,
  onPhoneChange,
  error,
}: {
  itemLabel: string;
  usdAmount: number;
  phone: string;
  onPhoneChange: (val: string) => void;
  error: string | null;
}) {
  const kshAmount = usdToKsh(usdAmount);
  return (
    <div className="mpesa-box">
      <div className="mpesa-box-head">
        <div>
          <span className="eyebrow">M-Pesa STK Push · MakamescoPay</span>
          <strong>{formatKsh(kshAmount)}</strong>
        </div>
        <small>
          {itemLabel} · ${usdAmount.toFixed(2)} ($1 = {USD_TO_KSH} KSH)
        </small>
      </div>
      <label className="mpesa-phone-label">
        M-Pesa Phone Number (Charged in KSH)
        <input
          required
          type="tel"
          value={phone}
          onChange={(e) => onPhoneChange(e.target.value)}
          placeholder="0712345678 or 254712345678"
        />
      </label>
      {error && <p className="mpesa-error">{error}</p>}
    </div>
  );
}

function Home({ go }: { go: (v: View) => void }) {
  return (
    <>
      <section className="hero">
        <div className="hero-bg" />
        <div className="particles">
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
        <div className="hero-content">
          <div className="hero-emblem">
            <Emblem />
          </div>
          <div className="illuminati-seal">
            Chartered Sub-Branch of the <strong>ILLUMINATI</strong> · Est. MDCCLXXVI
          </div>
          <h1>
            The world belongs to
            <br />
            those who <em>seek the truth.</em>
          </h1>
          <p>
            An autonomous philosophical sub-branch of the{" "}
            <strong className="illuminati-inline">ILLUMINATI</strong>—carrying the unbroken flame of
            1776 through knowledge, independent thought, and enlightenment.
          </p>
          <div className="hero-actions">
            <Button onClick={() => go("membership")}>Apply for membership</Button>
            <Button ghost onClick={() => go("order")}>
              Discover the ILLUMINATI lineage
            </Button>
          </div>
        </div>
        <div className="scroll-mark">
          <span>Scroll to descend</span>
          <i />
        </div>
        <div className="hero-index">
          01 <span>/</span> 07
        </div>
      </section>

      <section className="manifesto section">
        <div className="vertical-label">Seventh Sub-Branch · ILLUMINATI</div>
        <div className="manifesto-mark">“</div>
        <div>
          <span className="eyebrow">ILLUMINATI · A covenant of reason</span>
          <h2>
            We do not worship darkness.
            <br />
            We enter it, so that we may <em>understand light.</em>
          </h2>
          <p>
            Chartered in the shadow of Ingolstadt as the Seventh Speculative Sub-Branch of the
            Bavarian <strong className="illuminati-inline">ILLUMINATI</strong>, The Luciferian
            Circle is a fictional modern philosophical society devoted to reason over superstition,
            inquiry over blind obedience, and the relentless refinement of the self.
          </p>
          <button className="text-link" onClick={() => go("philosophy")}>
            Read our principles <span>→</span>
          </button>
        </div>
      </section>

      <section className="numbers">
        {[
          ["1776", "Chartered under the ILLUMINATI"],
          ["VII", "Speculative ILLUMINATI Sub-Branch"],
          ["∞", "The pursuit has no end"],
        ].map(([n, l]) => (
          <div key={l}>
            <strong>{n}</strong>
            <span>{l}</span>
          </div>
        ))}
      </section>

      <section className="illuminati-banner section">
        <div className="illuminati-watermark" aria-hidden="true">
          ILLUMINATI
        </div>
        <div className="illuminati-banner-head">
          <span className="eyebrow">The Living Sub-Branch · Ordo Lucis Aeternae</span>
          <h2>
            Born within the <em>ILLUMINATI.</em>
            <br />
            Preserved beyond the edicts.
          </h2>
          <p>
            When the parent Order of the <strong className="illuminati-inline">ILLUMINATI</strong>{" "}
            faced suppression in 1785, our fictional chronicle traces how its speculative scholars
            reformed as an autonomous sub-branch—entrusted with the Morning Star Codex and the seven
            degrees of ascent.
          </p>
        </div>
        <div className="branch-chronicle">
          <article>
            <span>01 · The Ingolstadt Charter</span>
            <h3>Roots in the 1776 ILLUMINATI</h3>
            <p>
              While Adam Weishaupt’s historical Bavarian ILLUMINATI challenged dogma in public life,
              an inner circle allegedly guarded pure philosophical inquiry.
            </p>
          </article>
          <article>
            <span>02 · The Seventh Sub-Branch</span>
            <h3>Dispersion & Continuity</h3>
            <p>
              Rather than vanish under the Bavarian decrees, The Luciferian Circle emerged in our
              mythology as a quiet ILLUMINATI sub-branch devoted to scholarship, not politics.
            </p>
          </article>
          <article>
            <span>03 · The Morning Star Covenant</span>
            <h3>The Modern ILLUMINATI Chapter</h3>
            <p>
              Today, this sub-branch convenes thinkers, builders, and archivists across seven
              circles under the shared banner of Ordo Lucis Aeternae.
            </p>
          </article>
        </div>
        <Button ghost onClick={() => go("order")}>
          Read the full ILLUMINATI narrative
        </Button>
      </section>

      <section className="section preview-section">
        <SectionTitle eyebrow="The five pillars" title="A discipline of the awakened mind." />
        <div className="principle-preview">
          {principles.slice(0, 3).map((p) => (
            <article key={p[0]}>
              <span>{p[0]}</span>
              <h3>{p[1]}</h3>
              <p>{p[2]}</p>
            </article>
          ))}
        </div>
        <Button ghost onClick={() => go("philosophy")}>
          Explore the philosophy
        </Button>
      </section>

      <section className="invitation">
        <div className="invitation-ring">
          <Emblem />
        </div>
        <span className="eyebrow">A private invitation</span>
        <h2>
          Not everyone is meant
          <br />
          to enter the Circle.
        </h2>
        <p>
          Membership is reserved for those who demonstrate intellectual courage, disciplined
          curiosity, and respect for the pursuit of truth.
        </p>
        <Button onClick={() => go("membership")}>Begin your application</Button>
      </section>
    </>
  );
}

function OrderPage() {
  return (
    <main className="page">
      <section className="page-hero order-hero">
        <span className="eyebrow">ILLUMINATI Sub-Branch · History & mythology</span>
        <h1>
          A living sub-branch
          <br />
          of the <em>ILLUMINATI.</em>
        </h1>
        <p>
          Where the documented history of the Bavarian ILLUMINATI ends, the fictional narrative of
          our sub-branch begins.
        </p>
      </section>
      <section className="history-grid section">
        <aside>
          <span>Historical record</span>
          <strong>
            May 1<br />
            1776
          </strong>
          <p>Ingolstadt, Bavaria</p>
        </aside>
        <div>
          <SectionTitle eyebrow="The parent order" title="The Bavarian ILLUMINATI" />
          <p className="lead">
            Founded by professor of canon law Adam Weishaupt, the historical Order of the{" "}
            <strong className="illuminati-inline">ILLUMINATI</strong> sought to advance
            Enlightenment principles and oppose superstition and abuses of power.
          </p>
          <p>
            Its documented existence was brief. The group was prohibited by Bavarian edicts in the
            1780s and dissolved. Modern conspiracy narratives are not supported by historical
            evidence.
          </p>
          <div className="fact-note">
            <b>Historical fact</b>
            <span>
              This account refers to the real Bavarian Illuminati and is distinguished from the
              fictional ILLUMINATI sub-branch mythology presented on this site.
            </span>
          </div>
        </div>
      </section>
      <section className="fiction section">
        <div className="sigil-field">
          <Emblem />
        </div>
        <div>
          <span className="eyebrow">Seventh Sub-Branch of the ILLUMINATI</span>
          <h2>Ordo Lucis Aeternae</h2>
          <p>
            In the closing winter before Ingolstadt fell silent, our narrative imagines seven
            scholars chartering a speculative sub-branch of the{" "}
            <strong className="illuminati-inline">ILLUMINATI</strong>—named for the Morning Star,
            bearer of light before dawn. Not a conspiracy of control, but a quiet philosophical
            covenant devoted to knowledge, self-command, and nocturnal study.
          </p>
          <p>
            While the parent Order dissolved into history, this{" "}
            <strong className="illuminati-inline">ILLUMINATI</strong> sub-branch persisted in
            fictional continuity: safeguarding the Morning Star Codex, preserving the seven degrees
            of intellectual ascent, and welcoming seekers prepared to shed inherited certainty.
          </p>
        </div>
      </section>
      <section className="timeline section">
        {[
          [
            "1776",
            "The Bavarian ILLUMINATI",
            "Weishaupt establishes the historical Order of the ILLUMINATI in Ingolstadt.",
          ],
          [
            "1785",
            "The Sub-Branch Charter",
            "As Bavarian edicts prohibit secret societies, our fictional ILLUMINATI sub-branch disperses with the Codex.",
          ],
          [
            "1892",
            "The Speculative Conclave",
            "The ILLUMINATI sub-branch reconvenes in Zürich under the title Ordo Lucis Aeternae.",
          ],
          [
            "2025",
            "The Digital Chapter",
            "This modern archive opens to seekers worldwide as a fictional academic project.",
          ],
        ].map((x, i) => (
          <article key={x[0]}>
            <i>{String(i + 1).padStart(2, "0")}</i>
            <strong>{x[0]}</strong>
            <h3>{x[1]}</h3>
            <p>{x[2]}</p>
          </article>
        ))}
      </section>
    </main>
  );
}

function PhilosophyPage() {
  return (
    <main className="page">
      <section className="page-hero centered">
        <span className="eyebrow">The doctrine of inquiry</span>
        <h1>
          Five principles.
          <br />
          <em>One unending pursuit.</em>
        </h1>
        <p>Not commandments, but instruments for the disciplined mind.</p>
      </section>
      <section className="principles section">
        {principles.map((p, i) => (
          <article key={p[0]}>
            <div className="principle-sigil">
              <span>{["◈", "◇", "△", "○", "✦"][i]}</span>
            </div>
            <span className="eyebrow">{p[0]} · Founding principle</span>
            <h2>{p[1]}</h2>
            <p>{p[2]}</p>
            <div className="card-line" />
          </article>
        ))}
      </section>
    </main>
  );
}

function buildBookPrices(count: number): number[] {
  const cheapestIdx = Math.floor(Math.random() * count);
  const used = new Set<number>([99]);
  return Array.from({ length: count }, (_, idx) => {
    if (idx === cheapestIdx) return 99;
    let price = 119 + Math.floor(Math.random() * 380);
    while (used.has(price)) {
      price += 7;
    }
    used.add(price);
    return price;
  });
}

function ArchivesPage({ privateMode = false }: { privateMode?: boolean }) {
  const [query, setQuery] = useState("");
  const [checkoutBook, setCheckoutBook] = useState<{
    code: string;
    title: string;
    author: string;
    tag: string;
    price: number;
  } | null>(null);
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stkResult, setStkResult] = useState<StkPushResult | null>(null);
  const [pendingPayment, setPendingPayment] = useState<PendingMpesaPayment | null>(null);
  const [checkingPayment, setCheckingPayment] = useState(false);

  const bookPrices = useMemo(() => buildBookPrices(archiveItems.length), []);
  const pricedItems = archiveItems.map((book, idx) => ({
    ...book,
    coverIdx: idx,
    price: bookPrices[idx],
  }));
  const filtered = pricedItems.filter((x) => x.title.toLowerCase().includes(query.toLowerCase()));

  const openCheckout = (book: (typeof pricedItems)[number]) => {
    setCheckoutBook(book);
    setError(null);
    setStkResult(null);
    setPendingPayment(null);
  };

  const checkPaymentStatus = async (pending = pendingPayment) => {
    if (!pending) return;
    setCheckingPayment(true);
    const result = await pollMpesaPayment(pending, setStkResult);
    setStkResult(result);
    setCheckingPayment(false);
    if (
      (result.status === "completed" && result.saved) ||
      result.status === "failed" ||
      result.status === "cancelled"
    ) {
      setPendingPayment(null);
    }
  };

  const handleBookCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutBook) return;
    const normalized = normalizeKenyanPhone(phone);
    if (!normalized) {
      setError("Enter a valid Kenyan M-Pesa number (e.g. 0712345678 or 254712345678).");
      return;
    }
    const amountKsh = usdToKsh(checkoutBook.price);
    setSubmitting(true);
    setError(null);
    const params: StkPushParams = {
      phoneNumber: normalized,
      amountKsh,
      accountReference: checkoutBook.code.replace(/[^A-Za-z0-9-]/g, "").slice(0, 16) || "BOOK",
      transactionDesc: `${checkoutBook.title} (${formatKsh(amountKsh)})`,
      productType: "archive",
      productName: checkoutBook.title,
    };
    const created = await createMpesaStkPush(params);
    setSubmitting(false);
    if (!created.ok || !created.reference) {
      setError(created.error || "Failed to initiate M-Pesa STK Push.");
      return;
    }
    const pending = { reference: created.reference, params };
    setPendingPayment(pending);
    setStkResult(created);
    await checkPaymentStatus(pending);
  };

  return (
    <main className={privateMode ? "archive-inner" : "page"}>
      {!privateMode && (
        <section className="page-hero archive-hero">
          <span className="eyebrow">The private collection</span>
          <h1>The Archives</h1>
          <p>
            Fragments of philosophy, history, and forbidden inquiry—preserved for the discerning
            mind.
          </p>
        </section>
      )}
      <section className={privateMode ? "" : "section archive-section"}>
        <div className="archive-tools">
          <div>
            <span className="eyebrow">
              {privateMode ? "Restricted collection" : "Digital reading room"}
            </span>
            <h2>{privateMode ? "The Archives" : "Explore the collection"}</h2>
          </div>
          <label className="search">
            <span>⌕</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search manuscripts"
            />
          </label>
        </div>
        <div className="filters">
          <button className="active">All works</button>
          <button>Philosophy</button>
          <button>History</button>
          <button>Symbolism</button>
        </div>
        <div className="archive-grid">
          {filtered.map((book) => {
            const ksh = usdToKsh(book.price);
            return (
              <article className="book-card" key={book.title}>
                <div className={`book-cover cover-${book.coverIdx}`}>
                  <Emblem small />
                  <span>{book.code}</span>
                  <b>{book.title}</b>
                </div>
                <div>
                  <span className="eyebrow">{book.tag}</span>
                  <h3>{book.title}</h3>
                  <p>{book.author}</p>
                  <div className="book-footer">
                    <div className="book-price-group">
                      <span className="book-price">${book.price}</span>
                      <small className="book-ksh">{formatKsh(ksh)}</small>
                    </div>
                    <button onClick={() => openCheckout(book)}>
                      Checkout M-Pesa <span>→</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
      {checkoutBook && (
        <div className="checkout-backdrop" role="dialog" aria-modal="true">
          <div className="checkout-modal">
            <button type="button" className="checkout-close" onClick={() => setCheckoutBook(null)}>
              Close ×
            </button>
            {!stkResult ? (
              <form onSubmit={handleBookCheckout}>
                <span className="eyebrow">Digital Reading Room · M-Pesa Checkout</span>
                <h3>{checkoutBook.title}</h3>
                <p className="checkout-author">
                  {checkoutBook.code} · {checkoutBook.author}
                </p>
                <MpesaCheckoutSummary
                  itemLabel={checkoutBook.title}
                  usdAmount={checkoutBook.price}
                  phone={phone}
                  onPhoneChange={setPhone}
                  error={error}
                />
                <Button type="submit" disabled={submitting}>
                  {submitting
                    ? "Sending STK Push..."
                    : `Pay ${formatKsh(usdToKsh(checkoutBook.price))} via M-Pesa`}
                </Button>
              </form>
            ) : (
              <div className="confirmation">
                <Emblem />
                <span className="eyebrow">
                  {stkResult.status === "completed" && stkResult.saved
                    ? "Payment completed"
                    : "M-Pesa STK Push"}
                </span>
                <h2>
                  {stkResult.status === "completed" && stkResult.saved
                    ? "Payment received."
                    : stkResult.status === "completed"
                      ? "Payment completed; records need attention."
                      : stkResult.status === "failed" || stkResult.status === "cancelled"
                        ? "Payment not completed."
                        : "Complete payment on your phone."}
                </h2>
                <p>{stkResult.error || stkResult.message}</p>
                <div>
                  <span>{stkResult.reference || stkResult.phoneNumber}</span>
                  <strong>{formatKsh(stkResult.amountKsh ?? usdToKsh(checkoutBook.price))}</strong>
                </div>
                {stkResult.depositId && <small>Deposit reference: {stkResult.depositId}</small>}
                {pendingPayment ? (
                  <Button
                    type="button"
                    disabled={checkingPayment}
                    onClick={() => void checkPaymentStatus()}
                  >
                    {checkingPayment ? "Checking payment..." : "Check payment status"}
                  </Button>
                ) : stkResult.status === "failed" || stkResult.status === "cancelled" ? (
                  <Button
                    type="button"
                    onClick={() => {
                      setStkResult(null);
                      setPendingPayment(null);
                    }}
                  >
                    Try another payment
                  </Button>
                ) : (
                  <Button
                    type="button"
                    onClick={() => {
                      setStkResult(null);
                      setCheckoutBook(null);
                    }}
                  >
                    Return to reading room
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

function MembershipPage({ go }: { go: (v: View) => void }) {
  const [selected, setSelected] = useState("The Initiate");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [country, setCountry] = useState("Kenya");
  const [introduction, setIntroduction] = useState("");
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stkResult, setStkResult] = useState<StkPushResult | null>(null);
  const [pendingPayment, setPendingPayment] = useState<PendingMpesaPayment | null>(null);
  const [checkingPayment, setCheckingPayment] = useState(false);

  const selectedTier = tiers.find((t) => t.name === selected) ?? tiers[1];
  const selectedKsh = usdToKsh(selectedTier.usd);

  const checkPaymentStatus = async (pending = pendingPayment) => {
    if (!pending) return;
    setCheckingPayment(true);
    const result = await pollMpesaPayment(pending, setStkResult);
    setStkResult(result);
    setCheckingPayment(false);
    if (
      (result.status === "completed" && result.saved) ||
      result.status === "failed" ||
      result.status === "cancelled"
    ) {
      setPendingPayment(null);
    }
  };

  const handleMembershipCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeKenyanPhone(phone);
    if (!normalized) {
      setError("Enter a valid Kenyan M-Pesa number (e.g. 0712345678 or 254712345678).");
      return;
    }
    setSubmitting(true);
    setError(null);
    const params: StkPushParams = {
      phoneNumber: normalized,
      amountKsh: selectedKsh,
      accountReference: `OLA-${selectedTier.mark}`,
      transactionDesc: `${selectedTier.name} Membership (${formatKsh(selectedKsh)})`,
      productType: "membership",
      productName: selectedTier.name,
      customerEmail: email,
      application: {
        fullName,
        email,
        username,
        country,
        introduction,
        tier: selectedTier.name,
      },
    };
    const created = await createMpesaStkPush(params);
    setSubmitting(false);
    if (!created.ok || !created.reference) {
      setError(created.error || "Failed to initiate M-Pesa STK Push.");
      return;
    }
    const pending = { reference: created.reference, params };
    setPendingPayment(pending);
    setStkResult(created);
    await checkPaymentStatus(pending);
  };

  return (
    <main className="page">
      <section className="page-hero centered membership-hero">
        <span className="eyebrow">ILLUMINATI Sub-Branch · Cross the threshold</span>
        <h1>
          Choose your
          <br />
          <em>place in the Circle.</em>
        </h1>
        <p>Every path within our ILLUMINATI sub-branch begins with a deliberate first step.</p>
      </section>
      <section className="tiers section">
        {tiers.map((tier) => (
          <article className={tier.featured ? "featured" : ""} key={tier.name}>
            {tier.featured && <span className="recommend">Council recommendation</span>}
            <div className="tier-mark">{tier.mark}</div>
            <span className="eyebrow">Circle {tier.mark}</span>
            <h2>{tier.name}</h2>
            <p>{tier.copy}</p>
            <strong>
              {tier.price}
              <small> / month · {formatKsh(usdToKsh(tier.usd))}</small>
            </strong>
            <ul>
              {tier.benefits.map((x) => (
                <li key={x}>
                  <span>◇</span>
                  {x}
                </li>
              ))}
            </ul>
            <Button
              ghost={!tier.featured}
              onClick={() => {
                setSelected(tier.name);
                document.getElementById("application")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              Select this circle
            </Button>
          </article>
        ))}
      </section>
      <section className="application section" id="application">
        <div className="application-copy">
          <span className="eyebrow">The first threshold</span>
          <h2>Request admission.</h2>
          <p>
            Applications are reviewed by the membership council. M-Pesa checkout settles directly in
            Kenyan Shillings at $1 = {USD_TO_KSH} KSH via MakamescoPay STK Push.
          </p>
          <div className="privacy-note">
            <b>M-Pesa Checkout · KSH</b>
            <span>
              Total due for {selectedTier.name}: {formatKsh(selectedKsh)} ({selectedTier.price} ×{" "}
              {USD_TO_KSH} KSH).
            </span>
          </div>
        </div>
        {!stkResult ? (
          <form onSubmit={handleMembershipCheckout}>
            <div className="form-grid">
              <label>
                Full name
                <input
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your full name"
                />
              </label>
              <label>
                Email address
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                />
              </label>
              <label>
                Username
                <input
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Choose a public name"
                />
              </label>
              <label>
                Country
                <select value={country} onChange={(e) => setCountry(e.target.value)}>
                  <option>Kenya</option>
                  <option>United States</option>
                  <option>United Kingdom</option>
                  <option>Germany</option>
                  <option>Other</option>
                </select>
              </label>
            </div>
            <label>
              Personal introduction
              <textarea
                value={introduction}
                onChange={(e) => setIntroduction(e.target.value)}
                placeholder="Tell the council what you seek..."
                rows={4}
              />
            </label>
            <label>
              Membership selection
              <select value={selected} onChange={(e) => setSelected(e.target.value)}>
                {tiers.map((x) => (
                  <option key={x.name} value={x.name}>
                    {x.name} — {formatKsh(usdToKsh(x.usd))} ({x.price})
                  </option>
                ))}
              </select>
            </label>
            <MpesaCheckoutSummary
              itemLabel={selectedTier.name}
              usdAmount={selectedTier.usd}
              phone={phone}
              onPhoneChange={setPhone}
              error={error}
            />
            <label className="check">
              <input required type="checkbox" />
              <span>
                I accept the Society guidelines and understand the M-Pesa STK prompt will charge{" "}
                {formatKsh(selectedKsh)}.
              </span>
            </label>
            <Button type="submit" disabled={submitting}>
              {submitting
                ? "Sending STK Push..."
                : `Pay ${formatKsh(selectedKsh)} via M-Pesa STK Push`}
            </Button>
          </form>
        ) : (
          <div className="confirmation">
            <Emblem />
            <span className="eyebrow">
              {stkResult.status === "completed" && stkResult.saved
                ? "Payment completed"
                : "M-Pesa STK Push"}
            </span>
            <h2>
              {stkResult.status === "completed" && stkResult.saved
                ? "Payment received."
                : stkResult.status === "completed"
                  ? "Payment completed; records need attention."
                  : stkResult.status === "failed" || stkResult.status === "cancelled"
                    ? "Payment not completed."
                    : "Complete payment on your phone."}
            </h2>
            <p>
              {stkResult.error || stkResult.message} Request for {selected} ({stkResult.phoneNumber}
              ).
            </p>
            <div>
              <span>{stkResult.reference || "MakamescoPay STK Push"}</span>
              <strong>{formatKsh(stkResult.amountKsh ?? selectedKsh)}</strong>
            </div>
            {stkResult.depositId && <small>Deposit reference: {stkResult.depositId}</small>}
            {pendingPayment ? (
              <Button disabled={checkingPayment} onClick={() => void checkPaymentStatus()}>
                {checkingPayment ? "Checking payment..." : "Check payment status"}
              </Button>
            ) : stkResult.status === "failed" || stkResult.status === "cancelled" ? (
              <Button
                onClick={() => {
                  setStkResult(null);
                  setPendingPayment(null);
                }}
              >
                Try another payment
              </Button>
            ) : (
              <Button onClick={() => go("login")}>Continue to member login</Button>
            )}
          </div>
        )}
      </section>
    </main>
  );
}

function AuthPage({
  register = false,
  go,
  afterAuth = "dashboard",
  onAuthenticated,
}: {
  register?: boolean;
  go: (v: View) => void;
  afterAuth?: View;
  onAuthenticated: (user: User) => void;
}) {
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!supabase) {
      setError(
        "Supabase is not configured. Add the public project URL and anon key to your environment.",
      );
      return;
    }
    if (register && password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      if (register) {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName, username } },
        });
        if (signUpError) throw signUpError;
        if (data.session && data.user) {
          onAuthenticated(data.user);
          go(afterAuth);
        } else {
          setNotice("Account created. Check your email to confirm the address, then sign in.");
        }
      } else {
        const { data, error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInError) throw signInError;
        onAuthenticated(data.user);
        go(afterAuth);
      }
    } catch (authError) {
      setError(
        authError instanceof Error ? authError.message : "Unable to complete authentication.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasswordReset = async () => {
    setError(null);
    setNotice(null);
    if (!supabase) {
      setError(
        "Supabase is not configured. Add the public project URL and anon key to your environment.",
      );
      return;
    }
    if (!email.trim()) {
      setError("Enter your email address first.");
      return;
    }
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email);
      if (resetError) {
        setError(resetError.message);
        return;
      }
      setNotice("If an account exists for that email, a password reset link has been sent.");
    } catch (resetError) {
      setError(
        resetError instanceof Error ? resetError.message : "Unable to send a password reset email.",
      );
    }
  };

  return (
    <main className="auth-page">
      <div className="auth-art">
        <Brand />
        <div>
          <span className="eyebrow">The private threshold</span>
          <h1>
            Enter not as you were,
            <br />
            <em>but as you intend to become.</em>
          </h1>
        </div>
        <span>ILLUMINATI Sub-Branch · Ordo Lucis Aeternae · MMXXV</span>
      </div>
      <div className="auth-panel">
        <button className="auth-close" onClick={() => go("home")}>
          Close ×
        </button>
        <div className="auth-form">
          <Emblem small />
          <span className="eyebrow">{register ? "Request your cipher" : "Member access"}</span>
          <h2>{register ? "Create your account." : "Enter the Circle."}</h2>
          <p>
            {register
              ? "Your identity within the Order begins here."
              : "Present your credentials to continue."}
          </p>
          <form onSubmit={handleAuthSubmit}>
            {register && (
              <>
                <label>
                  Full name
                  <input
                    required
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Your full name"
                  />
                </label>
                <label>
                  Username
                  <input
                    required
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Choose a username"
                  />
                </label>
              </>
            )}
            <label>
              Email address
              <input
                required
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="member@circle.org"
              />
            </label>
            <label>
              Password
              <input
                required
                type="password"
                autoComplete={register ? "new-password" : "current-password"}
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
              />
            </label>
            {register && (
              <label>
                Confirm password
                <input
                  required
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••••••"
                />
              </label>
            )}
            {!register && (
              <div className="form-options">
                <label className="check">
                  <input type="checkbox" />
                  <span>Remember me</span>
                </label>
                <button type="button" onClick={handlePasswordReset}>
                  Forgot password?
                </button>
              </div>
            )}
            {error && (
              <p className="auth-message error" role="alert">
                {error}
              </p>
            )}
            {notice && (
              <p className="auth-message" role="status">
                {notice}
              </p>
            )}
            <Button type="submit" disabled={submitting}>
              {submitting ? "Please wait..." : register ? "Create account" : "Enter the Circle"}
            </Button>
          </form>
          <div className="auth-switch">
            {register ? "Already initiated?" : "Not yet a member?"}{" "}
            <button onClick={() => go(register ? "login" : "register")}>
              {register ? "Sign in" : "Request admission"}
            </button>
          </div>
          {!register && (
            <button className="admin-access-link" onClick={() => go("admin")}>
              Administration access <span>↗</span>
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

function Community() {
  const posts = [
    [
      "AC",
      "Aurelia Cassian",
      "Keeper · VI",
      "The ethics of forbidden knowledge",
      "Can the pursuit of knowledge remain virtuous when its consequences cannot be predicted? I would value the Circle’s perspective.",
      "Philosophy",
      "42",
    ],
    [
      "VM",
      "Vesper Morrow",
      "Enlightened · V",
      "Symbolic parallels in the Prometheus myth",
      "I have added a comparative reading of the morning star and Promethean fire to the archive notes.",
      "Luciferian Studies",
      "28",
    ],
    [
      "TH",
      "Theon Hale",
      "Adept · IV",
      "A field note from ancient Pergamon",
      "Three architectural alignments suggest the sanctuary was designed around the winter solstice.",
      "Ancient Civilizations",
      "16",
    ],
  ];
  return (
    <div className="community">
      <div className="dash-heading">
        <div>
          <span className="eyebrow">The agora</span>
          <h1>Discussions</h1>
        </div>
        <Button>Begin a discourse</Button>
      </div>
      <div className="community-layout">
        <div>
          <div className="category-pills">
            <button className="active">Latest</button>
            <button>Following</button>
            <button>Most regarded</button>
          </div>
          {posts.map((p) => (
            <article className="post" key={p[3]}>
              <div className="avatar">{p[0]}</div>
              <div className="post-body">
                <div className="post-author">
                  <b>{p[1]}</b>
                  <span>{p[2]} · 2h ago</span>
                </div>
                <span className="post-tag">{p[5]}</span>
                <h3>{p[3]}</h3>
                <p>{p[4]}</p>
                <div className="post-meta">
                  <button>◇ {p[6]} regards</button>
                  <button>□ 12 replies</button>
                  <button>Share ↗</button>
                </div>
              </div>
            </article>
          ))}
        </div>
        <aside className="trending">
          <span className="eyebrow">Now ascending</span>
          <h3>Trending conversations</h3>
          {[
            "The limits of rationalism",
            "Restoration of Codex VII",
            "Vienna salon reading list",
          ].map((x, i) => (
            <div key={x}>
              <span>0{i + 1}</span>
              <p>
                {x}
                <small>{31 - i * 7} contributions</small>
              </p>
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}

function Circles() {
  return (
    <div className="circles">
      <div className="dash-heading">
        <div>
          <span className="eyebrow">Your ascent</span>
          <h1>Seven Circles of Enlightenment</h1>
        </div>
        <span className="rank-status">
          Current rank <b>III · Initiate</b>
        </span>
      </div>
      <div className="rank-map">
        {ranks.map((r, i) => (
          <article className={i < 3 ? "unlocked" : ""} key={r[1]}>
            <div className="rank-orbit">
              <span>{r[0]}</span>
            </div>
            <div>
              <span className="eyebrow">Circle {r[0]}</span>
              <h3>{r[1]}</h3>
              <p>{r[2]}</p>
            </div>
            <small>{i < 2 ? "Completed" : i === 2 ? "Current circle · 64%" : "Veiled"}</small>
          </article>
        ))}
      </div>
    </div>
  );
}

function Events() {
  return (
    <div>
      <div className="dash-heading">
        <div>
          <span className="eyebrow">Council calendar</span>
          <h1>Gatherings</h1>
        </div>
        <Button>Calendar view</Button>
      </div>
      <div className="event-feature">
        <div>
          <span className="eyebrow">Featured private gathering</span>
          <h2>
            The Nocturne Salon:
            <br />
            Reason in an age of noise
          </h2>
          <p>
            A moderated conversation with members of the Fifth and Sixth Circles, broadcast from the
            Vienna chapter room.
          </p>
          <Button>Reserve a place</Button>
        </div>
        <time>
          <b>21</b>
          <span>
            December
            <br />
            20:00 CET
          </span>
        </time>
      </div>
      <div className="event-list">
        {[
          ["JAN 08", "Archive orientation", "Virtual · Reading Room"],
          ["JAN 17", "The alchemy of attention", "London Chapter"],
          ["FEB 02", "Council address MMXXV", "Private broadcast"],
        ].map((x) => (
          <article key={x[0]}>
            <b>{x[0]}</b>
            <h3>{x[1]}</h3>
            <span>{x[2]}</span>
            <button>Details →</button>
          </article>
        ))}
      </div>
    </div>
  );
}

function Portrait({ index, className = "" }: { index: number; className?: string }) {
  return (
    <div
      className={`legacy-image legacy-portrait portrait-${index} ${className}`}
      role="img"
      aria-label={`Fictional editorial portrait of ${legacyMembers[index].name}`}
    />
  );
}

function MemberBiography({ index, close }: { index: number; close: () => void }) {
  const member = legacyMembers[index];
  const milestones = [
    [member.joined, "Entered the Circle", `Began the formal study of the Order as ${member.rank}.`],
    [
      member.founded,
      `Founded ${member.company}`,
      "Established an independent enterprise shaped by disciplined long-term thinking.",
    ],
    [
      "2016",
      "International expansion",
      `Opened fictional operations beyond ${member.country} and formed a global leadership council.`,
    ],
    [
      "2019",
      "Established a foundation",
      "Created a fictional initiative supporting education, design, and independent research.",
    ],
    [
      "2022",
      "Recognized for innovation",
      `Received a fictional industry distinction for transformative work in ${member.profession.toLowerCase()}.`,
    ],
    [
      "2025",
      "A global legacy",
      "Convened an international network of founders, scholars, and emerging leaders.",
    ],
  ];
  return (
    <main className="legacy-profile">
      <button className="legacy-back" onClick={close}>
        ← Return to the Legacy
      </button>
      <section className="legacy-profile-hero">
        <Portrait index={index} />
        <div>
          <span className="eyebrow">Notable member · Fictional profile</span>
          <h1>{member.name}</h1>
          <p>{member.profession}</p>
          <div className="profile-facts">
            <span>
              Rank <b>{member.rank}</b>
            </span>
            <span>
              Member cipher <b>{member.id}</b>
            </span>
            <span>
              Joined <b>{member.joined}</b>
            </span>
            <span>
              Chapter <b>{member.city}</b>
            </span>
          </div>
        </div>
      </section>
      <section className="profile-editorial section">
        <aside>
          <span className="eyebrow">Personal philosophy</span>
          <blockquote>“{member.philosophy}”</blockquote>
          <div className="profile-seal">
            <Emblem />
            <span>
              Archived profile
              <br />
              Demonstration record
            </span>
          </div>
        </aside>
        <div className="profile-story">
          <span className="eyebrow">A life shaped by intention</span>
          <h2>Ambition, refined through discipline.</h2>
          <p className="lead">
            {member.name} is a wholly fictional {member.country}-based{" "}
            {member.profession.toLowerCase()} whose imagined career demonstrates the Circle’s ideals
            of independent thought, exacting craft, and responsible influence.
          </p>
          <p>
            After joining in {member.joined}, {member.name.split(" ")[0]} established{" "}
            {member.company}, an entirely fictional enterprise that grew through patient investment
            in people and ideas. The work is presented as conceptual editorial content and does not
            describe a real company, valuation, person, or society member.
          </p>
          <div className="bio-columns">
            <div>
              <h3>Business achievements</h3>
              <p>
                Built an interdisciplinary leadership team, expanded into international markets, and
                established a fictional valuation of {member.valuation}.
              </p>
            </div>
            <div>
              <h3>Philanthropic contributions</h3>
              <p>
                Supports fictional fellowships for independent research, apprenticeships, and the
                preservation of cultural archives.
              </p>
            </div>
            <div>
              <h3>Personal collection</h3>
              <p>
                Collects modernist design, rare first editions, and commissioned works by emerging
                fictional artists.
              </p>
            </div>
            <div>
              <h3>Private life</h3>
              <p>
                Divides time between {member.city} and the fictional properties catalogued in the
                Circle’s private registry.
              </p>
            </div>
          </div>
        </div>
      </section>
      <section className="member-timeline section">
        <SectionTitle
          eyebrow="The path to greatness"
          title={`Milestones of ${member.name}`}
          copy="A fictional chronology created for demonstration purposes."
        />
        <div>
          {milestones.map((item) => (
            <article key={item[0] + item[1]}>
              <strong>{item[0]}</strong>
              <i />
              <span>
                <h3>{item[1]}</h3>
                <p>{item[2]}</p>
              </span>
            </article>
          ))}
        </div>
      </section>
      <section className="profile-collection section">
        <SectionTitle eyebrow="The private registry" title="Objects and places of distinction." />
        <div className="profile-collection-grid">
          <article>
            <div className={`legacy-image legacy-vehicle vehicle-${index}`} />
            <span className="eyebrow">Private collection</span>
            <h3>{legacyVehicles[index][0]}</h3>
            <p>{legacyVehicles[index][3]}</p>
          </article>
          <article>
            <div className={`legacy-image legacy-estate estate-${index}`} />
            <span className="eyebrow">Principal residence</span>
            <h3>{legacyProperties[index][0]}</h3>
            <p>
              {legacyProperties[index][2]} · {legacyProperties[index][3]}
            </p>
          </article>
        </div>
      </section>
    </main>
  );
}

function LegacyPage() {
  const [selected, setSelected] = useState<number | null>(null);
  const [collection, setCollection] = useState("All members");
  if (selected !== null)
    return <MemberBiography index={selected} close={() => setSelected(null)} />;

  const visibleVehicles = legacyVehicles
    .map((vehicle, index) => ({ vehicle, index }))
    .filter(({ vehicle }) => collection === "All members" || vehicle[1] === collection);
  return (
    <main className="page legacy-page">
      <section className="legacy-hero">
        <div className="legacy-hero-sigil">
          <Emblem />
        </div>
        <div>
          <span className="eyebrow">The distinguished archive · Vol. VII</span>
          <h1>The Legacy</h1>
          <h2>
            Greatness leaves a mark.
            <br />
            <em>Legacy leaves a shadow.</em>
          </h2>
          <p>
            Throughout the Circle’s fictional history, certain individuals have distinguished
            themselves through extraordinary ambition, intellectual achievement, entrepreneurship
            and influence.
          </p>
          <Button
            onClick={() =>
              document.getElementById("notable-members")?.scrollIntoView({ behavior: "smooth" })
            }
          >
            Explore the legacy
          </Button>
        </div>
        <div className="legacy-scroll">
          <span>Enter the archive</span>
          <i />
        </div>
      </section>

      <section className="legacy-intro section" id="notable-members">
        <SectionTitle
          eyebrow="The names who shaped their worlds"
          title="Eight lives. Eight singular visions."
          copy="Every individual, biography, company, achievement, and valuation in this archive is entirely fictional and created for this academic website concept."
        />
        <span className="archive-number">ARCHIVE · 08</span>
      </section>
      <section className="member-gallery section">
        {legacyMembers.map((member, index) => (
          <article className="legacy-card" key={member.name}>
            <Portrait index={index} />
            <div className="legacy-card-rank">
              <span>{member.rank}</span>
              <b>0{index + 1}</b>
            </div>
            <div className="legacy-card-copy">
              <span className="eyebrow">{member.profession}</span>
              <h2>{member.name}</h2>
              <div className="legacy-card-meta">
                <span>{member.country}</span>
                <span>Member since {member.joined}</span>
              </div>
              <p>{member.summary}</p>
              <button onClick={() => setSelected(index)}>
                View full biography <span>→</span>
              </button>
            </div>
          </article>
        ))}
      </section>

      <section className="empire-section">
        <div className="section">
          <SectionTitle
            eyebrow="Fictional enterprise registry"
            title="Empires built through vision."
            copy="Illustrative companies and valuations created solely as demonstration content."
          />
          <div className="empire-grid">
            {legacyMembers.map((member, index) => (
              <article key={member.company}>
                <div className="company-mark">
                  {member.company
                    .split(" ")
                    .map((word) => word[0])
                    .slice(0, 2)
                    .join("")}
                </div>
                <span className="eyebrow">{member.profession}</span>
                <h3>{member.company}</h3>
                <p>{member.summary}</p>
                <div>
                  <span>
                    Founded <b>{member.founded}</b>
                  </span>
                  <span>
                    Illustrative value <b>{member.valuation}</b>
                  </span>
                </div>
                <small>Fictional company · Demonstration valuation</small>
                <i>0{index + 1}</i>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="legacy-collection section">
        <div className="collection-heading">
          <SectionTitle
            eyebrow="The private collections"
            title="Beyond ordinary."
            copy="A reflection of ambition, craftsmanship and personal achievement."
          />
          <label>
            View collection
            <select value={collection} onChange={(event) => setCollection(event.target.value)}>
              <option>All members</option>
              {legacyMembers.map((member) => (
                <option key={member.name}>{member.name}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="vehicle-grid">
          {visibleVehicles.map(({ vehicle, index }) => (
            <article key={vehicle[0]}>
              <div className={`legacy-image legacy-vehicle vehicle-${index}`} />
              <div>
                <span className="eyebrow">{vehicle[2]} · Private collection</span>
                <h3>{vehicle[0]}</h3>
                <p>{vehicle[3]}</p>
                <small>Fictional owner · {vehicle[1]}</small>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="properties-section">
        <div className="section">
          <SectionTitle
            eyebrow="The property registry"
            title="Residences of distinction."
            copy="Imagined homes in real cities. No real private addresses or ownership claims are represented."
          />
          <div className="property-grid">
            {legacyProperties.map((property, index) => (
              <article key={property[0]}>
                <div className={`legacy-image legacy-estate estate-${index}`} />
                <div>
                  <span className="eyebrow">{property[3]}</span>
                  <h3>{property[0]}</h3>
                  <p>{property[2]}</p>
                  <dl>
                    <div>
                      <dt>Residence</dt>
                      <dd>{property[4]}</dd>
                    </div>
                    <div>
                      <dt>Illustrative value</dt>
                      <dd>{property[5]}</dd>
                    </div>
                  </dl>
                  <small>Fictional owner · {property[1]}</small>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="legacy-stats">
        <span className="eyebrow">The collective measure · Illustrative website data</span>
        <div>
          {[
            ["120+", "Years of combined experience"],
            ["18", "Countries represented"],
            ["35+", "Fictional enterprises"],
            ["12", "Industries represented"],
            ["50+", "Philanthropic initiatives"],
          ].map((stat) => (
            <article key={stat[1]}>
              <strong>{stat[0]}</strong>
              <span>{stat[1]}</span>
            </article>
          ))}
        </div>
        <small>
          All figures are fictional demonstration content and do not represent real individuals,
          companies, valuations, or organizations.
        </small>
      </section>
    </main>
  );
}

function Overview({ setDash }: { setDash: (v: DashboardView) => void }) {
  return (
    <div>
      <div className="welcome">
        <span className="eyebrow">Wednesday · 18 December</span>
        <h1>
          Welcome back, <em>Aurelia.</em>
        </h1>
        <p>The Circle has moved while you were away.</p>
      </div>
      <div className="member-card">
        <div>
          <Brand compact />
          <span className="eyebrow">ILLUMINATI Sub-Branch · Ordo Lucis Aeternae</span>
          <h2>Aurelia Cassian</h2>
          <p>Member № OLA–7741–III</p>
        </div>
        <div className="card-rank">
          <span>Current circle</span>
          <strong>III</strong>
          <b>The Initiate</b>
        </div>
        <small>Valid through · XII / MMXXV</small>
      </div>
      <div className="stats">
        {[
          ["07", "Unread discussions"],
          ["03", "New archive texts"],
          ["02", "Upcoming gatherings"],
        ].map((x) => (
          <article key={x[1]}>
            <strong>{x[0]}</strong>
            <span>{x[1]}</span>
          </article>
        ))}
      </div>
      <div className="overview-grid">
        <section>
          <div className="panel-heading">
            <span className="eyebrow">From the council</span>
            <button>View all →</button>
          </div>
          <article className="announcement">
            <span>VII</span>
            <div>
              <small>Society announcement · 2 days ago</small>
              <h3>The winter solstice address</h3>
              <p>
                Members of all circles are invited to witness the annual address from the Council of
                Keepers.
              </p>
            </div>
          </article>
          <article className="announcement">
            <span>IV</span>
            <div>
              <small>Archive dispatch · 5 days ago</small>
              <h3>Three manuscripts restored</h3>
              <p>The Florence folios are now available in the digital reading room.</p>
            </div>
          </article>
        </section>
        <section>
          <div className="panel-heading">
            <span className="eyebrow">Continue your ascent</span>
          </div>
          <div className="progress-ring">
            <span>
              64<small>%</small>
            </span>
          </div>
          <h3>Path to the Adept</h3>
          <p>Complete two readings and contribute to one council discourse.</p>
          <button className="text-link" onClick={() => setDash("circles")}>
            View progression <span>→</span>
          </button>
        </section>
      </div>
    </div>
  );
}

function DepositHistory() {
  const [deposits, setDeposits] = useState<
    Array<{
      id: string;
      product_name: string;
      amount_kes: number;
      status: string;
      provider_checkout_id: string | null;
      created_at: string;
    }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setError("Supabase is not configured.");
      setLoading(false);
      return;
    }
    let active = true;
    void client
      .from("deposits")
      .select("id, product_name, amount_kes, status, provider_checkout_id, created_at")
      .order("created_at", { ascending: false })
      .then(({ data, error: queryError }) => {
        if (!active) return;
        if (queryError) {
          setError(queryError.message);
        } else {
          setDeposits(data ?? []);
        }
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="deposit-history">
      <div className="dash-heading">
        <div>
          <span className="eyebrow">Payment activity</span>
          <h1>Your deposits</h1>
        </div>
      </div>
      {error && (
        <p className="auth-message error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p>Loading deposit history...</p>
      ) : deposits.length === 0 && !error ? (
        <p>No deposits yet.</p>
      ) : (
        <div className="deposit-list">
          {deposits.map((deposit) => (
            <article key={deposit.id}>
              <div>
                <b>{deposit.product_name}</b>
                <small>
                  {new Date(deposit.created_at).toLocaleString()} · Ref {deposit.id.slice(0, 8)}
                </small>
              </div>
              <span>{formatKsh(deposit.amount_kes)}</span>
              <strong className={`deposit-status ${deposit.status}`}>{deposit.status}</strong>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Dashboard({
  go,
  user,
  onSignOut,
}: {
  go: (v: View) => void;
  user: User;
  onSignOut: () => void;
}) {
  const [dash, setDash] = useState<DashboardView>("overview");
  const [mobileNav, setMobileNav] = useState(false);
  const displayName =
    typeof user.user_metadata.full_name === "string"
      ? user.user_metadata.full_name
      : user.email || "Member";
  const initials = displayName
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const nav: [DashboardView, string, string][] = [
    ["overview", "Overview", "⌂"],
    ["community", "Discussions", "◇"],
    ["archives", "The Archives", "▤"],
    ["circles", "Seven Circles", "◎"],
    ["events", "Events", "□"],
    ["deposits", "Deposits", "$"],
  ];
  return (
    <main className="dashboard">
      <aside className={mobileNav ? "dash-sidebar open" : "dash-sidebar"}>
        <button className="brand-button" onClick={() => go("home")}>
          <Brand />
        </button>
        <div className="sidebar-label">The private chamber</div>
        <nav>
          {nav.map((x) => (
            <button
              key={x[0]}
              className={dash === x[0] ? "active" : ""}
              onClick={() => {
                setDash(x[0]);
                setMobileNav(false);
              }}
            >
              <i>{x[2]}</i>
              {x[1]}
              {x[0] === "community" && <b>7</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button>
            <span className="avatar">{initials}</span>
            <span>
              {displayName}
              <small>{user.email}</small>
            </span>
            <i>•••</i>
          </button>
          <button onClick={onSignOut}>
            ↙ <span>Sign out</span>
          </button>
        </div>
      </aside>
      <section className="dash-main">
        <header className="dash-top">
          <button className="mobile-dash-menu" onClick={() => setMobileNav(!mobileNav)}>
            Menu
          </button>
          <span>Private member chamber</span>
          <div>
            <button>⌕</button>
            <button className="notification">
              ◇<i />
            </button>
            <span className="avatar">{initials}</span>
          </div>
        </header>
        <div className="dash-content">
          {dash === "overview" && <Overview setDash={setDash} />}
          {dash === "community" && <Community />}
          {dash === "archives" && <ArchivesPage privateMode />}
          {dash === "circles" && <Circles />}
          {dash === "events" && <Events />}
          {dash === "deposits" && <DepositHistory />}
        </div>
      </section>
    </main>
  );
}

function Footer({ go }: { go: (v: View) => void }) {
  return (
    <footer>
      <div>
        <Brand />
        <p>
          Knowledge is power.
          <br />
          Darkness is the beginning.
        </p>
      </div>
      <div>
        <span>Explore</span>
        <button onClick={() => go("order")}>The Order</button>
        <button onClick={() => go("philosophy")}>Philosophy</button>
        <button onClick={() => go("archives")}>Archives</button>
        <button onClick={() => go("legacy")}>The Legacy</button>
      </div>
      <div>
        <span>Membership</span>
        <button onClick={() => go("membership")}>Apply</button>
        <button onClick={() => go("login")}>Member login</button>
        <button onClick={() => go("register")}>Registration</button>
      </div>
      <small>
        © MMXXV Ordo Lucis Aeternae
        <br />
        An ILLUMINATI sub-branch · Fictional academic project
      </small>
    </footer>
  );
}

const INVITATION_DELAY_MS = 5000;

export default function App() {
  const [view, setView] = useState<View>(() => {
    const path = window.location.pathname.replace(/^\/|\/$/g, "");
    const validViews: View[] = [
      "home",
      "order",
      "philosophy",
      "archives",
      "legacy",
      "membership",
      "login",
      "register",
      "dashboard",
      "admin",
    ];
    return validViews.includes(path as View) ? ((path || "home") as View) : "home";
  });
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileRole, setProfileRole] = useState<string | null>(null);
  const [profileReady, setProfileReady] = useState(false);
  const [popupOpen, setPopupOpen] = useState(false);
  const [popupVariant, setPopupVariant] = useState<PopupVariant>("main");
  const viewRef = useRef<View>("home");
  const popupOpenRef = useRef(false);
  const dismissedThisSessionRef = useRef(false);
  const mainShownThisSessionRef = useRef(false);
  const exitShownThisSessionRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const loadProfileRole = useCallback(async (userId: string) => {
    if (!supabase) {
      setProfileRole(null);
      setProfileReady(true);
      return;
    }
    setProfileReady(false);
    const { data, error } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .maybeSingle();
    if (error) {
      console.error("Unable to load the signed-in user's profile role:", error);
      setProfileRole(null);
    } else {
      setProfileRole(data?.role ?? null);
    }
    setProfileReady(true);
  }, []);

  const onAuthenticated = useCallback(
    (user: User) => {
      setAuthUser(user);
      setAuthReady(true);
      void loadProfileRole(user.id);
    },
    [loadProfileRole],
  );

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setAuthReady(true);
      setProfileReady(true);
      return;
    }

    let active = true;
    let profileRequest = 0;
    const applyUser = (user: User | null) => {
      if (!active) return;
      setAuthUser(user);
      setAuthReady(true);
      if (!user) {
        profileRequest += 1;
        setProfileRole(null);
        setProfileReady(true);
        return;
      }

      const requestId = ++profileRequest;
      setProfileReady(false);
      void client
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle()
        .then(({ data, error }) => {
          if (!active || requestId !== profileRequest) return;
          if (error) {
            console.error("Unable to load the signed-in user's profile role:", error);
            setProfileRole(null);
          } else {
            setProfileRole(data?.role ?? null);
          }
          setProfileReady(true);
        });
    };

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, session) => {
      applyUser(session?.user ?? null);
    });
    void client.auth
      .getSession()
      .then(({ data, error }) => {
        if (error) {
          console.error("Unable to restore the Supabase session:", error);
          applyUser(null);
          return;
        }
        applyUser(data.session?.user ?? null);
      })
      .catch((error: unknown) => {
        console.error("Unable to restore the Supabase session:", error);
        applyUser(null);
      });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  viewRef.current = view;
  popupOpenRef.current = popupOpen;

  const go = useCallback((next: View) => {
    setView(next);
    window.history.pushState({}, "", next === "home" ? "/" : `/${next}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      const path = window.location.pathname.replace(/^\/|\/$/g, "");
      const validViews: View[] = [
        "home",
        "order",
        "philosophy",
        "archives",
        "legacy",
        "membership",
        "login",
        "register",
        "dashboard",
        "admin",
      ];
      setView(validViews.includes(path as View) ? ((path || "home") as View) : "home");
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    if (isInvitationDismissed()) {
      dismissedThisSessionRef.current = true;
      return;
    }

    timerRef.current = window.setTimeout(() => {
      if (
        dismissedThisSessionRef.current ||
        mainShownThisSessionRef.current ||
        popupOpenRef.current
      ) {
        return;
      }
      const active = viewRef.current;
      if (
        active === "membership" ||
        active === "login" ||
        active === "register" ||
        active === "dashboard" ||
        active === "admin"
      ) {
        return;
      }
      mainShownThisSessionRef.current = true;
      setPopupVariant("main");
      setPopupOpen(true);
    }, INVITATION_DELAY_MS);

    const isFinePointer = window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
    const handleMouseOut = (event: MouseEvent) => {
      if (!isFinePointer) return;
      if (event.relatedTarget !== null || event.clientY > 12) return;
      if (
        dismissedThisSessionRef.current ||
        popupOpenRef.current ||
        exitShownThisSessionRef.current ||
        mainShownThisSessionRef.current
      ) {
        return;
      }
      const active = viewRef.current;
      if (
        active === "membership" ||
        active === "login" ||
        active === "register" ||
        active === "dashboard" ||
        active === "admin"
      ) {
        return;
      }
      exitShownThisSessionRef.current = true;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setPopupVariant("exit");
      setPopupOpen(true);
    };

    document.addEventListener("mouseout", handleMouseOut);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      document.removeEventListener("mouseout", handleMouseOut);
    };
  }, []);

  const finalizePopupClose = useCallback((dontShowAgain: boolean) => {
    dismissedThisSessionRef.current = true;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (dontShowAgain) {
      persistInvitationDismissal();
    }
    setPopupOpen(false);
  }, []);

  const handleClaimMembership = useCallback(
    (dontShowAgain: boolean) => {
      finalizePopupClose(dontShowAgain);
      go("membership");
    },
    [finalizePopupClose, go],
  );

  const handleExploreCircle = useCallback(
    (dontShowAgain: boolean) => {
      finalizePopupClose(dontShowAgain);
      go("philosophy");
    },
    [finalizePopupClose, go],
  );

  const handleSignOut = useCallback(async () => {
    if (!supabase) {
      go("home");
      return;
    }
    const { error } = await supabase.auth.signOut();
    if (error) {
      window.alert(`Unable to sign out: ${error.message}`);
      return;
    }
    go("home");
  }, [go]);

  let pageContent: React.ReactNode;
  if (view === "login" || view === "register") {
    pageContent = (
      <AuthPage register={view === "register"} go={go} onAuthenticated={onAuthenticated} />
    );
  } else if (view === "dashboard") {
    if (!authReady) {
      pageContent = (
        <main className="auth-page">
          <div className="auth-panel">Restoring session...</div>
        </main>
      );
    } else if (!authUser) {
      pageContent = <AuthPage go={go} onAuthenticated={onAuthenticated} />;
    } else {
      pageContent = <Dashboard go={go} user={authUser} onSignOut={handleSignOut} />;
    }
  } else if (view === "admin") {
    if (!authReady || (authUser && !profileReady)) {
      pageContent = (
        <main className="auth-page">
          <div className="auth-panel">Verifying administration access...</div>
        </main>
      );
    } else if (!authUser) {
      pageContent = <AuthPage go={go} afterAuth="admin" onAuthenticated={onAuthenticated} />;
    } else if (profileRole !== "admin") {
      pageContent = (
        <main className="auth-page">
          <div className="auth-panel">
            <div className="auth-form">
              <span className="eyebrow">Access restricted</span>
              <h2>Administrator access required.</h2>
              <p>Your account does not have the administrator role.</p>
              <Button onClick={() => go("dashboard")}>Return to member area</Button>
              <button className="admin-access-link" onClick={handleSignOut}>
                Sign out
              </button>
            </div>
          </div>
        </main>
      );
    } else {
      pageContent = <Admin onExit={() => go("home")} />;
    }
  } else {
    pageContent = (
      <div className="site">
        <Header view={view} go={go} />
        {view === "home" && <Home go={go} />}
        {view === "order" && <OrderPage />}
        {view === "philosophy" && <PhilosophyPage />}
        {view === "archives" && <ArchivesPage />}
        {view === "legacy" && <LegacyPage />}
        {view === "membership" && <MembershipPage go={go} />}
        <Footer go={go} />
      </div>
    );
  }

  return (
    <>
      {pageContent}
      <MembershipPopup
        open={popupOpen}
        variant={popupVariant}
        onClose={finalizePopupClose}
        onClaimMembership={handleClaimMembership}
        onExploreCircle={handleExploreCircle}
      />
    </>
  );
}

import { Emblem } from "./ui";

export function Admin({ onExit }: { onExit: () => void }) {
  return (
    <main className="admin-shell">
      <aside className="admin-sidebar">
        <button className="admin-brand" onClick={onExit} aria-label="Return to the website">
          <Emblem small />
          <span>
            Ordo Lucis
            <small>Administration</small>
          </span>
        </button>
        <nav aria-label="Administration">
          <button className="active"><i>⌂</i>Overview</button>
          <button><i>◇</i>Applications<b>48</b></button>
          <button><i>♙</i>Members</button>
          <button><i>▤</i>Archives</button>
          <button><i>◎</i>Events</button>
        </nav>
        <button className="admin-return" onClick={onExit}>↙ Return to website</button>
      </aside>
      <section className="admin-main">
        <header className="admin-topbar">
          <span>Administration</span>
          <div>
            <button aria-label="Notifications">◇<i /></button>
            <span className="avatar">SC</span>
          </div>
        </header>
        <div className="admin-content">
          <div className="dash-heading">
            <div>
              <span className="eyebrow">Steward access</span>
              <h1>Administration</h1>
            </div>
            <span className="live-badge">System operational</span>
          </div>
          <div className="stats admin-stats">
            {[
              ["1,337", "Total members", "+4.8%"],
              ["48", "Pending applications", "+12"],
              ["1,104", "Active memberships", "82.5%"],
              ["$68.4k", "Simulated revenue", "+9.2%"],
            ].map((x) => (
              <article key={x[1]}>
                <span>{x[1]}</span>
                <strong>{x[0]}</strong>
                <small>{x[2]} this month</small>
              </article>
            ))}
          </div>
          <section className="admin-table">
            <div className="table-head">
              <div>
                <span className="eyebrow">Membership council</span>
                <h2>Pending applications</h2>
              </div>
              <button>View all 48 →</button>
            </div>
            {[
              ["LM", "Leona Maris", "The Initiate", "Germany"],
              ["ES", "Elias Soren", "The Inner Circle", "Denmark"],
              ["NV", "Noa Vale", "The Seeker", "United Kingdom"],
              ["AR", "Ari Renaud", "The Initiate", "France"],
            ].map((x) => (
              <div className="applicant" key={x[1]}>
                <span className="avatar">{x[0]}</span>
                <p><b>{x[1]}</b><small>{x[3]}</small></p>
                <span>{x[2]}</span>
                <time>2 hours ago</time>
                <div>
                  <button className="approve">Approve</button>
                  <button>Review</button>
                </div>
              </div>
            ))}
          </section>
        </div>
      </section>
    </main>
  );
}

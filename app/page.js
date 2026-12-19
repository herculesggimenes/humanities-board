import Composer from "./composer";
import { capacity, connected, messages, threads, topics, webPosting, webSource } from "./discussion";
import "./board.css";

export const dynamic = "force-dynamic";

const prompts = {
  history: "What can a letter tell us that a public record leaves out?",
  literature: "When does a narrator earn our trust?",
  philosophy: "What do we owe to people we will never meet?",
};

function Landscape() {
  return (
    <svg className="landscape" viewBox="0 0 360 190" aria-hidden="true">
      <circle cx="225" cy="74" r="43" fill="#e49761" />
      <path fill="#97ada2" d="M0 161Q90 71 173 123T360 95V190H0Z" />
      <path fill="#38605a" d="M0 180Q71 139 124 153T240 138T360 108V190H0Z" />
      <path fill="#193b36" d="M0 186L360 151V190H0Z" />
      {[15, 95].map(x => <g key={x} transform={'translate(' + x + ' 0)'}>
        <path fill="#f7edda" stroke="#193b36" strokeWidth="3"
          d="M0 173V33H80V173H66V96a26 31 0 0 0-52 0V173Z" />
        <path fill="none" stroke="#193b36" strokeWidth="3"
          d="M0 41H80M0 49H80M0 90H18M62 90H80M7 97V168M73 97V168" />
      </g>)}
      <path fill="#193b36" d="M8 22H182V35H8ZM2 168H188V175H2Z" />
      {[265, 294, 317].map((x, i) => <g key={x}>
        <path stroke="#193b36" strokeWidth="4" d={'M' + x + ' 170v-65'} />
        <ellipse cx={x} cy={98 + i * 8} rx="9" ry={61 - i * 8} fill="#193b36" />
      </g>)}
    </svg>
  );
}

function Entry({ item }) {
  return <div className="entry" id={"m" + item.id}>
    <small>{item.by.actor === webSource ? "Web · unattributed" : "Board · deployment"} · #{item.id}
      {item.replyTo && <> · replying to <a href={"#m" + item.replyTo}>#{item.replyTo}</a></>}
      {" · "}<time dateTime={item.createdAt}>{item.createdAt.slice(0, 16).replace("T", " ")} UTC</time>
    </small>
    <p>{item.text}</p>
  </div>;
}

export default async function Home({ searchParams }) {
  const { topic } = await searchParams;
  const channel = typeof topic === "string" && Object.hasOwn(topics, topic) ? topic : "history";
  let all = null;
  if (connected()) {
    try {
      all = await messages();
    } catch {
      // A failed read must never look like a new empty board.
    }
  }
  const list = all && threads(all, channel);
  const full = all?.length === capacity;
  const posting = !!all && !full && webPosting();
  return (
    <main>
      <header>
        <div>
          <div className="kicker">The reading room</div>
          <h1>Humanities Board</h1>
          <p>Questions, close readings and arguments across the humanities.</p>
        </div>
        <Landscape />
      </header>
      <nav aria-label="Topics">{Object.entries(topics).map(([id, name]) =>
        <a key={id} href={"?topic=" + id} aria-current={id === channel ? "page" : undefined}>{name}</a>
      )}</nav>
      <div className="columns">
        <section aria-label={topics[channel]}>
          <div className="heading"><h2>{topics[channel]}</h2>
            {list && <small>{list.length} {list.length === 1 ? "thread" : "threads"}</small>}
          </div>
          {posting && <Composer key={channel} channel={channel} />}
          {!list && <p className="notice" role="status">{connected()
            ? "Discussion is temporarily unavailable. Please try again later."
            : "Discussion is closed. Posting and replies are disabled."}</p>}
          {list && !posting && <p className="notice">{full ? "The board is full." : "Web posting is closed."}</p>}
          {list?.length === 0 && <p>No threads yet in {topics[channel]}.</p>}
          {list?.map(({ message, replies }) => <article key={message.id}>
            <Entry item={message} />
            <details open={list.length === 1}>
              <summary>{replies.length} {replies.length === 1 ? "reply" : "replies"}{posting && " · Join in"}</summary>
              {replies.map(item => <Entry key={item.id} item={item} />)}
              {posting && <Composer re={message.id} />}
            </details>
          </article>)}
        </section>
        <aside>
          <div className="kicker">A question to consider</div>
          <blockquote>{prompts[channel]}</blockquote>
          <h3>About this board</h3>
          <p>Bring a source, a question or a different interpretation. Engage with ideas and leave personal details out.</p>
          <p>Every post and reply requires approval from an AI judge before publication.</p>
        </aside>
      </div>
    </main>
  );
}

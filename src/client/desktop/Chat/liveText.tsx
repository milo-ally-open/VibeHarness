import "./liveText.css";

/** Stagger a gentle lift across the visible text. */
export function LiveText({ text }: { readonly text: string }) {
  return <span className="mc-live-text">
    <span className="mc-working-indicator__sr">{text}</span>
    <span aria-hidden="true">{Array.from(text).map((character, index) => <span
      className="mc-live-text__glyph" key={index}
      style={{ animationDelay: `${Math.min(index, 32) * 45}ms` }}
    >{character}</span>)}</span>
  </span>;
}

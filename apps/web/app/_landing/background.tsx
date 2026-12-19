/**
 * The smoke behind the whole landing page. A fixed layer, because background-attachment: fixed
 * does not work on iPhone. Photo: https://www.pexels.com/photo/10050570/ (Pexels license).
 */
export function Background() {
  return (
    <div className="lp-bg" aria-hidden>
      <picture>
        <source media="(max-width: 600px)" srcSet="/bg/a-phone.webp" />
        <img src="/bg/a.webp" alt="" fetchPriority="high" />
      </picture>
    </div>
  );
}

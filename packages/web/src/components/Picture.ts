import type { Markdown } from "effect/ui/html";

/**
 * A picture in Markdown shows as a link. The browser would load its address at once, and an agent
 * can write what it read into an address: a page would then send it out with no click. Each
 * `Markdown.view` takes these views.
 */
export const pictureLinks = <Msg>(): Pick<Markdown.Views<Msg>, "Image"> => ({
  Image: (h, { alt, url }) =>
    h.a
      .attr("href", url)
      .attr("target", "_blank")
      .attr("rel", "noreferrer")
      .children(alt.trim() === "" ? url : alt),
});

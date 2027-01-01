import { decodeHTML } from "entities";

const ELEMENTS_WITHOUT_TEXT: ReadonlySet<string> = new Set(["script", "style", "noscript"]);

/** An element of a parsed HTML text. */
export class HtmlElement {
  readonly children: (HtmlElement | string)[] = [];

  constructor(
    readonly tag: string,
    readonly attributes: ReadonlyMap<string, string> = new Map(),
    readonly parent: HtmlElement | null = null,
  ) {}

  /** The text inside, without the one of scripts and styles. */
  get text(): string {
    if (ELEMENTS_WITHOUT_TEXT.has(this.tag)) return "";
    return this.children.map((child) => (typeof child === "string" ? child : child.text)).join("");
  }

  /** The elements directly inside. */
  get childElements(): HtmlElement[] {
    return this.children.filter((child) => typeof child !== "string");
  }

  /** Every element inside, in the order of the text. */
  get descendants(): HtmlElement[] {
    return this.childElements.flatMap((child) => [child, ...child.descendants]);
  }

  /** Returns the elements inside with a tag name. */
  all(tag: string): HtmlElement[] {
    return this.descendants.filter((element) => element.tag === tag);
  }

  /** Tells whether the element is inside one with one of the tag names. */
  isInside(tags: readonly string[]): boolean {
    for (let { parent } = this; parent !== null; { parent } = parent) if (tags.includes(parent.tag)) return true;
    return false;
  }
}

/** Parses an HTML text, and returns an element that holds all of it. */
export function parseHtml(html: string): HtmlElement {
  const root = new HtmlElement("");
  let current = root;
  let text = "";
  const endText = (): void => {
    if (text !== "") current.children.push(decodeHTML(text));
    text = "";
  };

  new HTMLRewriter()
    .on("*", {
      element(found) {
        endText();
        const attributes = new Map([...found.attributes].map(([name, value]) => [name, decodeHTML(value)]));
        const parent = current;
        const element = new HtmlElement(found.tagName, attributes, parent);
        parent.children.push(element);
        if (!found.canHaveContent) return;
        current = element;
        found.onEndTag(() => {
          endText();
          current = parent;
        });
      },
    })
    .onDocument({
      text(chunk) {
        text += chunk.text;
      },
      comments: endText,
      end: endText,
    })
    .transform(html);
  return root;
}

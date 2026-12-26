import {
  Paragraph,
  TextRun,
  ExternalHyperlink,
  HeadingLevel,
  BorderStyle,
  ShadingType,
  type ParagraphChild,
} from "docx";

interface PMMark {
  type: string;
  attrs?: Record<string, any>;
}

interface PMNode {
  type: string;
  attrs?: Record<string, any>;
  content?: PMNode[];
  text?: string;
  marks?: PMMark[];
}

interface RunOverrides {
  italics?: boolean;
  color?: string;
}

const HEADING_LEVELS: Record<
  number,
  (typeof HeadingLevel)[keyof typeof HeadingLevel]
> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
};

// Unsafe links exports as plain text
function safeHref(node: PMNode): string | undefined {
  const raw = node.marks?.find((m) => m.type === "link")?.attrs?.href;

  return typeof raw === "string" && /^(https?:|mailto:)/i.test(raw)
    ? raw
    : undefined;
}

function textRunFromNode(
  node: PMNode,
  overrides: RunOverrides = {},
  isLink = false,
): TextRun {
  const marks = new Set((node.marks ?? []).map((m) => m.type));

  return new TextRun({
    text: node.text ?? "",
    bold: marks.has("bold"),
    italics: marks.has("italic"),
    strike: marks.has("strike"),
    ...(marks.has("underline") || isLink ? { underline: {} } : {}),
    ...(isLink ? { style: "Hyperlink" } : {}),
    ...(marks.has("code") ? { font: "Courier New" } : {}),
    ...overrides,
  });
}

function inlineChildren(
  node: PMNode,
  overrides: RunOverrides = {},
): ParagraphChild[] {
  if (!node.content) {
    return [];
  }

  return node.content.flatMap((child): ParagraphChild[] => {
    if (child.type === "hardBreak") {
      return [new TextRun({ break: 1 })];
    }

    if (child.type !== "text") {
      return [];
    }

    const href = safeHref(child);
    const run = textRunFromNode(child, overrides, !!href);

    return href
      ? [new ExternalHyperlink({ link: href, children: [run] })]
      : [run];
  });
}

export function proseMirrorJsonToDocxChildren(root: PMNode): Paragraph[] {
  const out: Paragraph[] = [];

  // Each ordered list restarts at 1
  let listInstance = 0;

  function walk(node: PMNode, listDepth = 0, ordered = false, instance = 0) {
    switch (node.type) {
      case "doc": {
        node.content?.forEach((c) => walk(c));

        break;
      }

      case "paragraph": {
        out.push(new Paragraph({ children: inlineChildren(node) }));

        break;
      }

      case "heading": {
        const level =
          HEADING_LEVELS[node.attrs?.level ?? 1] ?? HeadingLevel.HEADING_1;

        out.push(
          new Paragraph({ heading: level, children: inlineChildren(node) }),
        );

        break;
      }

      case "blockquote": {
        node.content?.forEach((c) => {
          if (c.type === "paragraph") {
            const children = inlineChildren(c, {
              italics: true,
              color: "505050",
            });

            out.push(
              new Paragraph({
                indent: { left: 400 },
                spacing: { before: 100, after: 100 },
                border: {
                  left: {
                    style: BorderStyle.SINGLE,
                    size: 12,
                    color: "37352F",
                    space: 8,
                  },
                },
                children,
              }),
            );
          } else {
            walk(c, listDepth, ordered, instance);
          }
        });

        break;
      }

      case "codeBlock": {
        const text = node.content?.map((c) => c.text ?? "").join("") ?? "";

        out.push(
          new Paragraph({
            children: text.split("\n").map(
              (line, i) =>
                new TextRun({
                  text: line,
                  font: "Courier New",
                  break: i > 0 ? 1 : 0,
                }),
            ),
            shading: { type: ShadingType.CLEAR, fill: "F4F4F5" },
          }),
        );

        break;
      }

      case "bulletList": {
        node.content?.forEach((li) => walk(li, listDepth + 1, false, instance));

        break;
      }

      case "orderedList": {
        const listId = ++listInstance;

        node.content?.forEach((li) => walk(li, listDepth + 1, true, listId));

        break;
      }

      case "listItem": {
        node.content?.forEach((c) => {
          if (c.type === "paragraph") {
            out.push(
              new Paragraph({
                ...(!ordered ? { bullet: { level: listDepth - 1 } } : {}),
                ...(ordered
                  ? {
                      numbering: {
                        reference: "default-numbering",
                        level: listDepth - 1,
                        instance,
                      },
                    }
                  : {}),
                children: inlineChildren(c),
              }),
            );
          } else {
            walk(c, listDepth, ordered, instance);
          }
        });

        break;
      }

      case "horizontalRule": {
        out.push(
          new Paragraph({ children: [new TextRun({ text: "——————————" })] }),
        );

        break;
      }

      default: {
        node.content?.forEach((c) => walk(c, listDepth, ordered, instance));
      }
    }
  }

  walk(root);

  return out;
}

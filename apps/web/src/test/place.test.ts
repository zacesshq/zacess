import { beforeEach, describe, expect, it } from "vitest";
import { blockOf, elementAt, placeOf } from "@/lib/place";

let root: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `
    <main id="root">
      <h2 id="b0">Signals</h2>
      <ul id="b1"><li>First</li><li>Second <em id="inner">point</em></li></ul>
      <div id="b2"><span id="plain">No position here</span></div>
      <section id="t-b1"><ul><li>Premier</li><li>Deuxième</li></ul></section>
      <p id="x-b3">Not a block</p>
      <p id="b">Not a block either</p>
      <p id="b3x">Nor this one</p>
      <blockquote id="b5"><p>One</p><p id="second">Two</p></blockquote>
      <table><tbody><tr><td><div id="b7"><span id="deep">Inside a cell</span></div></td></tr></tbody></table>
      <p id="b12">Twelve</p>
    </main>`;
  root = document.getElementById("root")!;
});

describe("blockOf", () => {
  it("finds the block of an element, of text inside it and of the translated copy", () => {
    expect(blockOf(document.getElementById("inner"))?.id).toBe(1);
    expect(blockOf(document.getElementById("inner")!.firstChild)?.element.id).toBe("b1");
    expect(blockOf(root.querySelector("#t-b1 li"))).toMatchObject({ id: 1, element: root.querySelector("#t-b1") });
  });

  // ids count up through a document, so a place saved further in has an id of two digits or more
  it("reads an id of more than one digit", () => {
    expect(blockOf(document.getElementById("b12"))?.id).toBe(12);
    expect(placeOf(document.getElementById("b12")!)).toEqual({ block: 12, part: 0 });
  });

  it("gives nothing outside a block or for an id that only looks like one", () => {
    expect(blockOf(null)).toBeNull();
    expect(blockOf(root)).toBeNull();
    expect(blockOf(document.getElementById("x-b3"))).toBeNull();
    expect(blockOf(document.getElementById("b"))).toBeNull();
    expect(blockOf(document.getElementById("b3x"))).toBeNull();
  });
});

describe("placeOf", () => {
  it("counts the part inside a block", () => {
    expect(placeOf(document.getElementById("inner")!)).toEqual({ block: 1, part: 1 });
    expect(placeOf(root.querySelector("#b1 li")!)).toEqual({ block: 1, part: 0 });
    expect(placeOf(document.getElementById("b0")!)).toEqual({ block: 0, part: 0 });
  });

  it("counts a block that is a position itself as its first part", () => {
    expect(placeOf(document.getElementById("b5")!)).toEqual({ block: 5, part: 0 });
    expect(placeOf(root.querySelector("#b5 p")!)).toEqual({ block: 5, part: 1 });
    expect(placeOf(document.getElementById("second")!)).toEqual({ block: 5, part: 2 });
  });

  it("gives the start of a block for an element with no part of its own", () => {
    expect(placeOf(document.getElementById("plain")!)).toEqual({ block: 2, part: 0 });
  });

  it("gives the start of a block when the nearest position is outside the block", () => {
    expect(placeOf(document.getElementById("deep")!)).toEqual({ block: 7, part: 0 });
  });

  it("gives nothing outside a block", () => {
    expect(placeOf(document.getElementById("x-b3")!)).toBeNull();
  });
});

describe("elementAt", () => {
  it("finds a part in the first copy and in the translated one", () => {
    expect(elementAt(root, { block: 1, part: 0 })?.textContent).toBe("First");
    expect(elementAt(root, { block: 1, part: 1 }, "t-")?.textContent).toBe("Deuxième");
    expect(elementAt(root, { block: 0, part: 0 })?.id).toBe("b0");
  });

  it("finds each part of a block that is a position itself", () => {
    expect(elementAt(root, { block: 5, part: 0 })?.id).toBe("b5");
    expect(elementAt(root, { block: 5, part: 2 })?.id).toBe("second");
  });

  it("falls back to the start of the block when the part is gone", () => {
    expect(elementAt(root, { block: 1, part: 40 })?.textContent).toBe("First");
    expect(elementAt(root, { block: 1, part: 40 }, "t-")?.textContent).toBe("Premier");
    expect(elementAt(root, { block: 2, part: 3 })?.id).toBe("b2");
  });

  it("gives nothing when the block is gone", () => {
    expect(elementAt(root, { block: 9, part: 0 })).toBeNull();
    expect(elementAt(root, { block: 0, part: 0 }, "t-")).toBeNull();
  });
});

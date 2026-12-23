import { expect, it } from "vitest";
import { mutationsOf } from "./GraphQl.ts";

it("finds the mutations of a document and nothing else", () => {
  expect(mutationsOf("{ viewer { login } }")).toEqual([]);
  expect(mutationsOf('query { search(query: "mutation { mergeBranch }") { x } }')).toEqual([]);
  expect(
    mutationsOf("# a\n,mutation M($a: [ID!]! = {b: 1}) @c { x: one(i: {y: $a}) { z } two }"),
  ).toEqual(["one", "two"]);
  expect(mutationsOf("query A { x } mutation mutation { one }")).toEqual(["one"]);
  expect(mutationsOf('mutation { a(b: """ \\""" } """) { c } }')).toEqual(["a"]);
});

it("does not guess at a document that it cannot read", () => {
  for (const text of ["mutation { ...F }", "mutation { a", 'mutation { a(b: "', "} {", "extend x"])
    expect(mutationsOf(text)).toBeNull();
});

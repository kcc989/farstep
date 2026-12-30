/**
 * `make`, run once for each object while that object lives. For what a view reads from values that
 * never change, such as the entries of a chat: a page that draws again gets the same answer.
 */
export const once = <Key extends WeakKey, Value>(make: (key: Key) => Value) => {
  const made = new WeakMap<Key, { readonly value: Value }>();

  return (key: Key): Value => {
    const before = made.get(key);

    if (before !== undefined) return before.value;

    const value = make(key);

    made.set(key, { value });

    return value;
  };
};

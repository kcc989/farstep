export const retry = async (work, { attempts = 3 } = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work(attempt);
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
  }
};

export const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export const chunk = (list, size) => {
  const parts = [];

  for (let at = 0; at < list.length; at += size) parts.push(list.slice(at, at + size));

  return parts;
};

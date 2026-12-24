/** The text of a file. Alchemy's bundler puts it in the Worker. */
declare module "*?raw" {
  const text: string;
  export default text;
}

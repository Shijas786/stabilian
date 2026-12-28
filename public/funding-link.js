export function fundingLink(index, vault) {
  if (!/^[1-9]\d{0,18}$/.test(index) || !/^C[A-Z2-7]{55}$/.test(vault)) {
    throw new Error('Invalid funding reference');
  }
  const url = new URL('https://stabilian.vercel.app/');
  url.searchParams.set('fund', index);
  url.searchParams.set('vault', vault);
  return url.href;
}

export async function writeFundingTag(index, vault) {
  const url = fundingLink(index, vault);
  if (!globalThis.NDEFReader) throw new Error('Web NFC unavailable. Share the link instead.');
  await new NDEFReader().write({ records: [{ recordType: 'url', data: url }] });
  return url;
}

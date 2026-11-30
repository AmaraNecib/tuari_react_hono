import { pathToFileURL } from 'node:url';

// GitHub's contains() environment selector is case-insensitive. Keep both
// workflow classifiers consistent with it, including preview tags without a dot.
export function isPreviewTag(tag) {
  return tag.toLowerCase().includes('-preview');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = process.env.RELEASE_TAG ?? process.env.INPUT_TAG_REF;
  if (!tag) {
    console.error('RELEASE_TAG or INPUT_TAG_REF is required');
    process.exitCode = 1;
  } else {
    console.log(isPreviewTag(tag));
  }
}

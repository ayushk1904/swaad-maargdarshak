import crypto from 'node:crypto';

export function createCommunityMediaStorage() {
  return {
    async save(media, context = {}) {
      const storageProvider = media.url ? 'external-url' : 'inline-data-url';
      const storageKey = [
        context.userId || 'anonymous',
        context.postKind || media.type,
        crypto.randomUUID()
      ].join('/');

      return {
        type: media.type,
        url: media.url || media.dataUrl,
        thumbnailUrl: media.thumbnailUrl,
        altText: media.altText,
        durationSeconds: media.durationSeconds,
        storageProvider,
        storageKey
      };
    }
  };
}

export const COMMUNITY_COLLECTIONS = {
  profiles: 'community_profiles',
  follows: 'community_follows',
  posts: 'community_posts',
  likes: 'community_likes',
  saves: 'community_saves',
  comments: 'community_comments'
};

let indexesReady = false;

export async function getCommunityCollections(db) {
  await ensureCommunityIndexes(db);

  return {
    users: db.collection('users'),
    profiles: db.collection(COMMUNITY_COLLECTIONS.profiles),
    follows: db.collection(COMMUNITY_COLLECTIONS.follows),
    posts: db.collection(COMMUNITY_COLLECTIONS.posts),
    likes: db.collection(COMMUNITY_COLLECTIONS.likes),
    saves: db.collection(COMMUNITY_COLLECTIONS.saves),
    comments: db.collection(COMMUNITY_COLLECTIONS.comments)
  };
}

export async function ensureCommunityIndexes(db) {
  if (indexesReady) return;

  const profiles = db.collection(COMMUNITY_COLLECTIONS.profiles);
  const follows = db.collection(COMMUNITY_COLLECTIONS.follows);
  const posts = db.collection(COMMUNITY_COLLECTIONS.posts);
  const likes = db.collection(COMMUNITY_COLLECTIONS.likes);
  const saves = db.collection(COMMUNITY_COLLECTIONS.saves);
  const comments = db.collection(COMMUNITY_COLLECTIONS.comments);

  await Promise.all([
    profiles.createIndex({ userId: 1 }, { unique: true }),
    profiles.createIndex({ username: 1 }, { unique: true }),
    profiles.createIndex({ username: 'text', bio: 'text' }),

    follows.createIndex({ followerId: 1, followingId: 1 }, { unique: true }),
    follows.createIndex({ followerId: 1, createdAt: -1 }),
    follows.createIndex({ followingId: 1, createdAt: -1 }),

    posts.createIndex({ authorId: 1, createdAt: -1 }),
    posts.createIndex({ kind: 1, createdAt: -1 }),
    posts.createIndex({ tags: 1, createdAt: -1 }),
    posts.createIndex({ recipeTitle: 1, createdAt: -1 }),
    posts.createIndex({
      caption: 'text',
      recipeTitle: 'text',
      tags: 'text',
      'recipe.ingredients': 'text'
    }),

    likes.createIndex({ userId: 1, postId: 1 }, { unique: true }),
    likes.createIndex({ postId: 1 }),

    saves.createIndex({ userId: 1, postId: 1 }, { unique: true }),
    saves.createIndex({ postId: 1 }),

    comments.createIndex({ postId: 1, createdAt: -1 }),
    comments.createIndex({ postId: 1, parentId: 1, createdAt: 1 }),
    comments.createIndex({ userId: 1, createdAt: -1 })
  ]);

  indexesReady = true;
}

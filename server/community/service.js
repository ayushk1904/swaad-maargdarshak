import { ObjectId } from 'mongodb';

import { getCommunityDb } from './db.js';
import { getCommunityCollections } from './models.js';
import { createCommunityMediaStorage } from './mediaStorage.js';
import {
  normalizeCommentPayload,
  normalizePostPayload,
  normalizeProfilePayload,
  validateUserTarget,
  validationError
} from './validators.js';

const mediaStorage = createCommunityMediaStorage();

export async function listFeed(currentUser, pagination) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  const followingIds = await getFollowingIds(currentUser.id, collections);
  const priorityIds = [...new Set([currentUser.id, ...followingIds])];

  const posts = await collections.posts.aggregate([
    {
      $addFields: {
        feedRank: {
          $cond: [{ $in: ['$authorId', priorityIds] }, 0, 1]
        }
      }
    },
    { $sort: { feedRank: 1, createdAt: -1, _id: -1 } },
    { $skip: pagination.cursor },
    { $limit: pagination.limit + 1 }
  ]).toArray();

  const page = posts.slice(0, pagination.limit);

  return {
    posts: await hydratePosts(page, currentUser, collections),
    nextCursor: posts.length > pagination.limit ? pagination.cursor + pagination.limit : null
  };
}

export async function listDiscover(currentUser) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  const [trendingRecipes, popularReels, recommended, creatorIds] = await Promise.all([
    collections.posts
      .find({ recipeTitle: { $ne: '' } })
      .sort({ 'counts.likes': -1, 'counts.comments': -1, createdAt: -1 })
      .limit(8)
      .toArray(),
    collections.posts
      .find({ kind: 'reel' })
      .sort({ 'counts.likes': -1, createdAt: -1 })
      .limit(8)
      .toArray(),
    collections.posts
      .find({})
      .sort({ createdAt: -1 })
      .limit(10)
      .toArray(),
    topCreatorIds(collections)
  ]);

  return {
    trendingRecipes: await hydratePosts(trendingRecipes, currentUser, collections),
    popularReels: await hydratePosts(popularReels, currentUser, collections),
    recommended: await hydratePosts(recommended, currentUser, collections),
    trendingCreators: await hydrateProfiles(creatorIds, currentUser.id, collections)
  };
}

export async function listReels(currentUser, pagination) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  const reels = await collections.posts
    .find({ kind: 'reel' })
    .sort({ createdAt: -1, _id: -1 })
    .skip(pagination.cursor)
    .limit(pagination.limit + 1)
    .toArray();

  const page = reels.slice(0, pagination.limit);

  return {
    reels: await hydratePosts(page, currentUser, collections),
    nextCursor: reels.length > pagination.limit ? pagination.cursor + pagination.limit : null
  };
}

export async function searchCommunity(currentUser, params) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  if (!params.q) return { users: [], posts: [] };

  const regex = new RegExp(escapeRegExp(params.q), 'i');
  const wantUsers = params.type === 'all' || params.type === 'users';
  const wantPosts = params.type !== 'users';

  const [users, posts] = await Promise.all([
    wantUsers ? searchUsers(regex, currentUser.id, collections) : Promise.resolve([]),
    wantPosts ? searchPosts(regex, params.type, currentUser, collections) : Promise.resolve([])
  ]);

  return { users, posts };
}

export async function getProfile(currentUser, userId = currentUser.id) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);
  await ensureProfileForUserId(userId, collections);

  const [profile] = await hydrateProfiles([userId], currentUser.id, collections);
  if (!profile) throw httpError(404, 'Profile not found.');

  const [posts, reels, savedDocs] = await Promise.all([
    collections.posts.find({ authorId: userId, kind: { $ne: 'reel' } }).sort({ createdAt: -1 }).limit(18).toArray(),
    collections.posts.find({ authorId: userId, kind: 'reel' }).sort({ createdAt: -1 }).limit(18).toArray(),
    userId === currentUser.id
      ? collections.saves.find({ userId }).sort({ createdAt: -1 }).limit(18).toArray()
      : Promise.resolve([])
  ]);

  const savedPostIds = savedDocs.map((doc) => doc.postId).filter(ObjectId.isValid).map((id) => new ObjectId(id));
  const saved = savedPostIds.length
    ? await collections.posts.find({ _id: { $in: savedPostIds } }).sort({ createdAt: -1 }).toArray()
    : [];

  return {
    profile,
    tabs: {
      posts: await hydratePosts(posts, currentUser, collections),
      reels: await hydratePosts(reels, currentUser, collections),
      saved: await hydratePosts(saved, currentUser, collections)
    }
  };
}

export async function updateProfile(currentUser, body) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  const payload = normalizeProfilePayload(body);
  const update = {
    ...payload,
    updatedAt: new Date()
  };

  await collections.profiles.updateOne(
    { userId: currentUser.id },
    { $set: update },
    { upsert: true }
  );

  const [profile] = await hydrateProfiles([currentUser.id], currentUser.id, collections);
  return { profile };
}

export async function followUser(currentUser, targetUserId) {
  validateUserTarget(currentUser.id, targetUserId);

  const collections = await getCollections();
  await ensureProfile(currentUser, collections);
  await ensureProfileForUserId(targetUserId, collections);

  await collections.follows.updateOne(
    { followerId: currentUser.id, followingId: targetUserId },
    { $setOnInsert: { followerId: currentUser.id, followingId: targetUserId, createdAt: new Date() } },
    { upsert: true }
  );

  const [profile] = await hydrateProfiles([targetUserId], currentUser.id, collections);
  return { profile };
}

export async function unfollowUser(currentUser, targetUserId) {
  validateUserTarget(currentUser.id, targetUserId);

  const collections = await getCollections();
  await collections.follows.deleteOne({ followerId: currentUser.id, followingId: targetUserId });

  const [profile] = await hydrateProfiles([targetUserId], currentUser.id, collections);
  return { profile };
}

export async function listFollowers(currentUser, userId) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  const docs = await collections.follows
    .find({ followingId: userId })
    .sort({ createdAt: -1 })
    .limit(80)
    .toArray();

  return {
    users: await hydrateProfiles(docs.map((doc) => doc.followerId), currentUser.id, collections)
  };
}

export async function listFollowing(currentUser, userId) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  const docs = await collections.follows
    .find({ followerId: userId })
    .sort({ createdAt: -1 })
    .limit(80)
    .toArray();

  return {
    users: await hydrateProfiles(docs.map((doc) => doc.followingId), currentUser.id, collections)
  };
}

export async function createPost(currentUser, body) {
  const collections = await getCollections();
  await ensureProfile(currentUser, collections);

  const payload = normalizePostPayload(body);
  const now = new Date();
  const media = await mediaStorage.save(payload.media, {
    userId: currentUser.id,
    postKind: payload.kind
  });

  const doc = {
    authorId: currentUser.id,
    kind: payload.kind,
    caption: payload.caption,
    recipeTitle: payload.recipeTitle || payload.recipe.name,
    tags: payload.tags,
    media,
    recipe: {
      ...payload.recipe,
      name: payload.recipe.name || payload.recipeTitle
    },
    counts: {
      likes: 0,
      comments: 0,
      saves: 0,
      shares: 0
    },
    createdAt: now,
    updatedAt: now
  };

  const result = await collections.posts.insertOne(doc);
  const [post] = await hydratePosts([{ ...doc, _id: result.insertedId }], currentUser, collections);
  return { post };
}

export async function likePost(currentUser, postId) {
  const collections = await getCollections();
  const _id = toObjectId(postId);
  await assertPostExists(_id, collections);

  const result = await collections.likes.updateOne(
    { userId: currentUser.id, postId },
    { $setOnInsert: { userId: currentUser.id, postId, createdAt: new Date() } },
    { upsert: true }
  );

  if (result.upsertedId) {
    await collections.posts.updateOne({ _id }, { $inc: { 'counts.likes': 1 } });
  }

  return getPostById(currentUser, postId);
}

export async function unlikePost(currentUser, postId) {
  const collections = await getCollections();
  const _id = toObjectId(postId);

  const result = await collections.likes.deleteOne({ userId: currentUser.id, postId });
  if (result.deletedCount) {
    await collections.posts.updateOne({ _id }, { $inc: { 'counts.likes': -1 } });
  }

  return getPostById(currentUser, postId);
}

export async function savePost(currentUser, postId) {
  const collections = await getCollections();
  const _id = toObjectId(postId);
  await assertPostExists(_id, collections);

  const result = await collections.saves.updateOne(
    { userId: currentUser.id, postId },
    { $setOnInsert: { userId: currentUser.id, postId, createdAt: new Date() } },
    { upsert: true }
  );

  if (result.upsertedId) {
    await collections.posts.updateOne({ _id }, { $inc: { 'counts.saves': 1 } });
  }

  return getPostById(currentUser, postId);
}

export async function unsavePost(currentUser, postId) {
  const collections = await getCollections();
  const _id = toObjectId(postId);

  const result = await collections.saves.deleteOne({ userId: currentUser.id, postId });
  if (result.deletedCount) {
    await collections.posts.updateOne({ _id }, { $inc: { 'counts.saves': -1 } });
  }

  return getPostById(currentUser, postId);
}

export async function sharePost(currentUser, postId) {
  const collections = await getCollections();
  const _id = toObjectId(postId);
  await assertPostExists(_id, collections);

  await collections.posts.updateOne({ _id }, { $inc: { 'counts.shares': 1 } });
  const result = await getPostById(currentUser, postId);

  return {
    ...result,
    shareUrl: `/community/posts/${postId}`
  };
}

export async function addComment(currentUser, postId, body) {
  const collections = await getCollections();
  const postObjectId = toObjectId(postId);
  await assertPostExists(postObjectId, collections);

  const payload = normalizeCommentPayload(body);

  if (payload.parentId) {
    const parent = await collections.comments.findOne({
      _id: toObjectId(payload.parentId),
      postId
    });
    if (!parent) throw validationError('Reply target was not found.');
  }

  const now = new Date();
  const doc = {
    postId,
    userId: currentUser.id,
    parentId: payload.parentId,
    text: payload.text,
    createdAt: now,
    updatedAt: now
  };

  const result = await collections.comments.insertOne(doc);
  await collections.posts.updateOne(
    { _id: postObjectId },
    { $inc: { 'counts.comments': 1 } }
  );

  const [comment] = await hydrateComments([{ ...doc, _id: result.insertedId }], currentUser.id, collections);

  return {
    comment,
    ...(await getPostById(currentUser, postId))
  };
}

export async function listComments(currentUser, postId) {
  const collections = await getCollections();
  toObjectId(postId);

  const comments = await collections.comments
    .find({ postId })
    .sort({ createdAt: 1 })
    .limit(120)
    .toArray();

  return {
    comments: await hydrateComments(comments, currentUser.id, collections)
  };
}

async function getPostById(currentUser, postId) {
  const collections = await getCollections();
  const post = await collections.posts.findOne({ _id: toObjectId(postId) });
  if (!post) throw httpError(404, 'Post not found.');

  const [hydrated] = await hydratePosts([post], currentUser, collections);
  return { post: hydrated };
}

async function getCollections() {
  const db = await getCommunityDb();
  return getCommunityCollections(db);
}

async function ensureProfile(currentUser, collections) {
  return ensureProfileForUser(currentUser.id, currentUser.name, collections);
}

async function ensureProfileForUserId(userId, collections) {
  const existing = await collections.profiles.findOne({ userId });
  if (existing) return existing;

  const user = await collections.users.findOne({ _id: ObjectId.isValid(userId) ? new ObjectId(userId) : userId });
  if (!user) throw httpError(404, 'User not found.');

  return ensureProfileForUser(userId, user.name || 'Swaad Creator', collections);
}

async function ensureProfileForUser(userId, name, collections) {
  const existing = await collections.profiles.findOne({ userId });
  if (existing) return existing;

  const username = buildUsername(name, userId);
  const now = new Date();
  const doc = {
    userId,
    username,
    bio: 'Sharing food stories, recipes, and kitchen experiments.',
    avatarUrl: '',
    createdAt: now,
    updatedAt: now
  };

  try {
    await collections.profiles.updateOne(
      { userId },
      { $setOnInsert: doc },
      { upsert: true }
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
    doc.username = `${username}-${String(userId).slice(-4)}`;
    await collections.profiles.updateOne(
      { userId },
      { $setOnInsert: doc },
      { upsert: true }
    );
  }

  return collections.profiles.findOne({ userId });
}

async function hydratePosts(posts, currentUser, collections) {
  if (!posts.length) return [];

  const postIds = posts.map((post) => String(post._id));
  const authorIds = [...new Set(posts.map((post) => post.authorId).filter(Boolean))];

  const [profiles, liked, saved] = await Promise.all([
    hydrateProfiles(authorIds, currentUser.id, collections),
    collections.likes.find({ userId: currentUser.id, postId: { $in: postIds } }).toArray(),
    collections.saves.find({ userId: currentUser.id, postId: { $in: postIds } }).toArray()
  ]);

  const profileMap = new Map(profiles.map((profile) => [profile.userId, profile]));
  const likedIds = new Set(liked.map((doc) => doc.postId));
  const savedIds = new Set(saved.map((doc) => doc.postId));

  return posts.map((post) => {
    const id = String(post._id);

    return {
      id,
      author: profileMap.get(post.authorId) || fallbackProfile(post.authorId),
      kind: post.kind,
      caption: post.caption,
      recipeTitle: post.recipeTitle,
      tags: post.tags || [],
      media: post.media,
      recipe: post.recipe || {},
      counts: normalizeCounts(post.counts),
      likedByMe: likedIds.has(id),
      savedByMe: savedIds.has(id),
      createdAt: post.createdAt,
      updatedAt: post.updatedAt
    };
  });
}

async function hydrateComments(comments, currentUserId, collections) {
  const userIds = [...new Set(comments.map((comment) => comment.userId))];
  const profiles = await hydrateProfiles(userIds, currentUserId, collections);
  const profileMap = new Map(profiles.map((profile) => [profile.userId, profile]));

  return comments.map((comment) => ({
    id: String(comment._id),
    postId: comment.postId,
    parentId: comment.parentId,
    text: comment.text,
    author: profileMap.get(comment.userId) || fallbackProfile(comment.userId),
    createdAt: comment.createdAt
  }));
}

async function hydrateProfiles(userIds, currentUserId, collections) {
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (!uniqueIds.length) return [];

  const objectIds = uniqueIds.filter(ObjectId.isValid).map((id) => new ObjectId(id));

  const [profileDocs, users, followerCounts, followingCounts, postCounts, followedByMe] = await Promise.all([
    collections.profiles.find({ userId: { $in: uniqueIds } }).toArray(),
    objectIds.length ? collections.users.find({ _id: { $in: objectIds } }).toArray() : Promise.resolve([]),
    aggregateCounts(collections.follows, 'followingId', uniqueIds),
    aggregateCounts(collections.follows, 'followerId', uniqueIds),
    aggregateCounts(collections.posts, 'authorId', uniqueIds),
    collections.follows.find({ followerId: currentUserId, followingId: { $in: uniqueIds } }).toArray()
  ]);

  const profileMap = new Map(profileDocs.map((profile) => [profile.userId, profile]));
  const userMap = new Map(users.map((user) => [String(user._id), user]));
  const followerMap = new Map(followerCounts.map((item) => [item._id, item.count]));
  const followingMap = new Map(followingCounts.map((item) => [item._id, item.count]));
  const postCountMap = new Map(postCounts.map((item) => [item._id, item.count]));
  const followedSet = new Set(followedByMe.map((doc) => doc.followingId));

  return uniqueIds.map((userId) => {
    const profile = profileMap.get(userId);
    const user = userMap.get(userId);
    const displayName = user?.name || profile?.username || 'Swaad Creator';

    return {
      userId,
      name: displayName,
      username: profile?.username || buildUsername(displayName, userId),
      bio: profile?.bio || '',
      avatarUrl: profile?.avatarUrl || avatarFor(displayName),
      followersCount: followerMap.get(userId) || 0,
      followingCount: followingMap.get(userId) || 0,
      postsCount: postCountMap.get(userId) || 0,
      followedByMe: userId !== currentUserId && followedSet.has(userId),
      isMe: userId === currentUserId
    };
  });
}

async function aggregateCounts(collection, field, values) {
  return collection.aggregate([
    { $match: { [field]: { $in: values } } },
    { $group: { _id: `$${field}`, count: { $sum: 1 } } }
  ]).toArray();
}

async function searchUsers(regex, currentUserId, collections) {
  const profileDocs = await collections.profiles
    .find({ $or: [{ username: regex }, { bio: regex }] })
    .limit(16)
    .toArray();

  const userIds = profileDocs.map((profile) => profile.userId);
  return hydrateProfiles(userIds, currentUserId, collections);
}

async function searchPosts(regex, type, currentUser, collections) {
  const filters = {
    all: [
      { recipeTitle: regex },
      { caption: regex },
      { tags: regex },
      { 'recipe.ingredients': regex }
    ],
    recipes: [{ recipeTitle: regex }, { 'recipe.name': regex }],
    tags: [{ tags: regex }],
    ingredients: [{ 'recipe.ingredients': regex }]
  };

  const posts = await collections.posts
    .find({ $or: filters[type] || filters.all })
    .sort({ createdAt: -1 })
    .limit(24)
    .toArray();

  return hydratePosts(posts, currentUser, collections);
}

async function topCreatorIds(collections) {
  const followed = await collections.follows.aggregate([
    { $group: { _id: '$followingId', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 8 }
  ]).toArray();

  if (followed.length) return followed.map((doc) => doc._id);

  const authors = await collections.posts.aggregate([
    { $group: { _id: '$authorId', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 8 }
  ]).toArray();

  return authors.map((doc) => doc._id);
}

async function getFollowingIds(userId, collections) {
  const docs = await collections.follows
    .find({ followerId: userId }, { projection: { followingId: 1 } })
    .toArray();

  return docs.map((doc) => doc.followingId);
}

async function assertPostExists(_id, collections) {
  const exists = await collections.posts.findOne({ _id }, { projection: { _id: 1 } });
  if (!exists) throw httpError(404, 'Post not found.');
}

function toObjectId(id) {
  if (!ObjectId.isValid(id)) throw validationError('Invalid post id.');
  return new ObjectId(id);
}

function normalizeCounts(counts = {}) {
  return {
    likes: Math.max(0, Number(counts.likes) || 0),
    comments: Math.max(0, Number(counts.comments) || 0),
    saves: Math.max(0, Number(counts.saves) || 0),
    shares: Math.max(0, Number(counts.shares) || 0)
  };
}

function buildUsername(name, userId) {
  const base = String(name || 'swaad-creator')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'swaad-creator';

  return `${base}-${String(userId).slice(-5)}`;
}

function avatarFor(name) {
  const label = encodeURIComponent(String(name || 'S').trim().slice(0, 1).toUpperCase() || 'S');
  return `https://ui-avatars.com/api/?name=${label}&background=cf3d32&color=fff&bold=true`;
}

function fallbackProfile(userId) {
  return {
    userId,
    name: 'Swaad Creator',
    username: buildUsername('Swaad Creator', userId),
    bio: '',
    avatarUrl: avatarFor('Swaad Creator'),
    followersCount: 0,
    followingCount: 0,
    postsCount: 0,
    followedByMe: false,
    isMe: false
  };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function httpError(status, publicMessage) {
  const error = new Error(publicMessage);
  error.status = status;
  error.publicMessage = publicMessage;
  return error;
}

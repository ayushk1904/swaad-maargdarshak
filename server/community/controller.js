import {
  addComment,
  createPost,
  followUser,
  getProfile,
  likePost,
  listComments,
  listDiscover,
  listFeed,
  listFollowers,
  listFollowing,
  listReels,
  savePost,
  searchCommunity,
  sharePost,
  unfollowUser,
  unlikePost,
  unsavePost,
  updateProfile
} from './service.js';
import {
  normalizeSearchParams,
  parsePagination
} from './validators.js';

export async function feedController(context) {
  return listFeed(context.currentUser, parsePagination(context.url, 8, 24));
}

export async function discoverController(context) {
  return listDiscover(context.currentUser);
}

export async function reelsController(context) {
  return listReels(context.currentUser, parsePagination(context.url, 5, 12));
}

export async function searchController(context) {
  return searchCommunity(context.currentUser, normalizeSearchParams(context.url));
}

export async function profileController(context, userId) {
  return getProfile(context.currentUser, userId === 'me' ? context.currentUser.id : userId);
}

export async function updateProfileController(context) {
  return updateProfile(context.currentUser, await context.readJson(context.req));
}

export async function followController(context, userId) {
  return followUser(context.currentUser, userId);
}

export async function unfollowController(context, userId) {
  return unfollowUser(context.currentUser, userId);
}

export async function followersController(context, userId) {
  return listFollowers(context.currentUser, userId === 'me' ? context.currentUser.id : userId);
}

export async function followingController(context, userId) {
  return listFollowing(context.currentUser, userId === 'me' ? context.currentUser.id : userId);
}

export async function createPostController(context) {
  return createPost(context.currentUser, await context.readJson(context.req));
}

export async function likeController(context, postId) {
  return likePost(context.currentUser, postId);
}

export async function unlikeController(context, postId) {
  return unlikePost(context.currentUser, postId);
}

export async function saveController(context, postId) {
  return savePost(context.currentUser, postId);
}

export async function unsaveController(context, postId) {
  return unsavePost(context.currentUser, postId);
}

export async function shareController(context, postId) {
  return sharePost(context.currentUser, postId);
}

export async function createCommentController(context, postId) {
  return addComment(context.currentUser, postId, await context.readJson(context.req));
}

export async function listCommentsController(context, postId) {
  return listComments(context.currentUser, postId);
}

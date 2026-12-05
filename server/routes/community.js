import {
  createCommentController,
  createPostController,
  discoverController,
  feedController,
  followController,
  followersController,
  followingController,
  likeController,
  listCommentsController,
  profileController,
  reelsController,
  saveController,
  searchController,
  shareController,
  unfollowController,
  unlikeController,
  unsaveController,
  updateProfileController
} from '../community/controller.js';

export async function routeCommunity(req, res, url, deps) {
  if (!url.pathname.startsWith('/api/community')) return false;

  const currentUser = await deps.requireUser(req);
  const context = {
    ...deps,
    req,
    url,
    currentUser
  };

  const parts = url.pathname.split('/').filter(Boolean);
  const resource = parts[2];
  const id = parts[3];
  const action = parts[4];

  if (req.method === 'GET' && resource === 'feed') {
    deps.sendJson(res, await feedController(context));
    return true;
  }

  if (req.method === 'GET' && resource === 'discover') {
    deps.sendJson(res, await discoverController(context));
    return true;
  }

  if (req.method === 'GET' && resource === 'reels') {
    deps.sendJson(res, await reelsController(context));
    return true;
  }

  if (req.method === 'GET' && resource === 'search') {
    deps.sendJson(res, await searchController(context));
    return true;
  }

  if (req.method === 'GET' && resource === 'profile' && id) {
    deps.sendJson(res, await profileController(context, id));
    return true;
  }

  if (req.method === 'PATCH' && resource === 'profile') {
    deps.sendJson(res, await updateProfileController(context));
    return true;
  }

  if (req.method === 'POST' && resource === 'follow' && id) {
    deps.sendJson(res, await followController(context, id));
    return true;
  }

  if (req.method === 'DELETE' && resource === 'follow' && id) {
    deps.sendJson(res, await unfollowController(context, id));
    return true;
  }

  if (req.method === 'GET' && resource === 'followers' && id) {
    deps.sendJson(res, await followersController(context, id));
    return true;
  }

  if (req.method === 'GET' && resource === 'following' && id) {
    deps.sendJson(res, await followingController(context, id));
    return true;
  }

  if (req.method === 'POST' && resource === 'posts' && !id) {
    deps.sendJson(res, await createPostController(context), 201);
    return true;
  }

  if (resource === 'posts' && id && action === 'like') {
    if (req.method === 'POST') {
      deps.sendJson(res, await likeController(context, id));
      return true;
    }
    if (req.method === 'DELETE') {
      deps.sendJson(res, await unlikeController(context, id));
      return true;
    }
  }

  if (resource === 'posts' && id && action === 'save') {
    if (req.method === 'POST') {
      deps.sendJson(res, await saveController(context, id));
      return true;
    }
    if (req.method === 'DELETE') {
      deps.sendJson(res, await unsaveController(context, id));
      return true;
    }
  }

  if (req.method === 'POST' && resource === 'posts' && id && action === 'share') {
    deps.sendJson(res, await shareController(context, id));
    return true;
  }

  if (resource === 'posts' && id && action === 'comments') {
    if (req.method === 'GET') {
      deps.sendJson(res, await listCommentsController(context, id));
      return true;
    }
    if (req.method === 'POST') {
      deps.sendJson(res, await createCommentController(context, id), 201);
      return true;
    }
  }

  deps.sendJson(res, { message: 'Community route not found.' }, 404);
  return true;
}

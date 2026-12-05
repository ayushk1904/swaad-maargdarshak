import { needsVisualContext, createSentenceBuffer, readCallStream } from './call-utils.js';

import { generateRecipeThroughJobs, readApiResponse } from './recipe-client.js';

const API_URL = getApiUrl();
const AUTH_TOKEN_KEY = 'swaad-auth-token';
const COMMUNITY_PAGE_SIZE = 6;
const COMMUNITY_REELS_PAGE_SIZE = 4;

const languages = [
  ['en', 'English'],
  ['hi', 'हिन्दी'],
  ['mr', 'मराठी'],
  ['ta', 'தமிழ்'],
  ['te', 'తెలుగు'],
  ['bn', 'বাংলা'],
  ['gu', 'ગુજરાતી'],
  ['kn', 'ಕನ್ನಡ'],
  ['ml', 'മലയാളം'],
  ['pa', 'ਪੰਜਾਬੀ']
];

const diets = ['No restriction', 'Vegetarian', 'Non-vegetarian', 'Vegan', 'Jain', 'Low-calorie'];
const quickAdds = ['Paneer', 'Rice', 'Lentils (Dal)', 'Spinach', 'Eggs', 'Chicken', 'Cauliflower'];
const recipePresets = [
  { tag: 'COMFORT IN A BOWL', title: 'Everyday dal & rice', dish: 'Dal Tadka', ingredients: ['Lentils (Dal)', 'Rice', 'Onion', 'Tomato'], image: 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?auto=format&fit=crop&w=800&q=80' },
  { tag: 'A HOMESTYLE FAVORITE', title: 'Creamy paneer curry', dish: 'Paneer Curry', ingredients: ['Paneer', 'Tomato', 'Onion', 'Garlic'], image: 'https://images.unsplash.com/photo-1631452180519-c014fe946bc7?auto=format&fit=crop&w=800&q=80' },
  { tag: 'MAKE IT A SPECIAL MEAL', title: 'Fragrant chicken biryani', dish: 'Chicken Biryani', diet: 'Non-vegetarian', ingredients: ['Rice', 'Chicken', 'Onion', 'Tomato'], image: 'https://images.unsplash.com/photo-1589302168068-964664d93dc0?auto=format&fit=crop&w=800&q=80' }
];

let activeRecognition = null;
let cameraRestartTimer = null;
let cameraRequest = null;
let cameraTurn = 0;
let prepareCallPromise = null;
let cameraSpeechTimer = null;
let cameraSpeechTask = null;
let recipeRequest = null;
let recipeProgressTimer = null;
let detectionTimer = null;
let detectionRequest = null;
let detectionGeneration = 0;

const state = {
  ingredients: ['Onion', 'Tomato', 'Potato'],
  ingredientDraft: '',
  menuOpen: false,
  checkedIngredients: [],
  completedSteps: [],
  copyStatus: '',
  voiceListening: false,
  cameraActive: false,
  cameraCallActive: false,
  cameraListening: false,
  cameraBusy: false,
  cameraStream: null,
  cameraTranscript: '',
  cameraReply: '',
  cameraError: '',
  cameraStatus: '',
  callStarting: false,
  callPreparing: false,
  callReady: false,
  cameraLatency: '',
  cameraFullView: false,
  cameraOpenFull: false,
  autoDetect: true,
  detectionResult: null,
  detectionFrame: '',
  detectionStatus: 'Ingredient detection starts with the call.',
  pendingTranscript: '',
  voiceStatus: '',
  currentSessionId: null,
  language: 'en',
  diet: 'No restriction',
  servings: 2,
  dish: '',
  recipe: null,
  videos: [],
  integrations: null,
  warnings: [],
  loading: false,
  recipeStatus: '',
  error: '',
  view: 'home',
  user: null,
  token: localStorage.getItem(AUTH_TOKEN_KEY) || '',
  authMode: 'login',
  authLoading: false,
  authError: '',
  community: {
    tab: 'feed',
    feed: {
      posts: [],
      cursor: null,
      hasMore: true,
      loading: false,
      error: ''
    },
    discover: {
      data: null,
      loading: false,
      error: ''
    },
    reels: {
      items: [],
      cursor: null,
      hasMore: true,
      loading: false,
      error: ''
    },
    profile: {
      userId: 'me',
      data: null,
      tab: 'posts',
      loading: false,
      error: ''
    },
    search: {
      q: '',
      type: 'all',
      loading: false,
      results: null,
      error: ''
    },
    create: {
      kind: 'image',
      mediaDataUrl: '',
      mediaFileName: '',
      submitting: false,
      error: ''
    },
    comments: {
      postId: null,
      items: [],
      loading: false,
      error: '',
      replyTo: null
    },
    recipePostId: null,
    followList: null
  }
};

const app = document.getElementById('root');
render();
restoreSession();
window.addEventListener('scroll', handleCommunityScroll, { passive: true });
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.cameraFullView) setCameraFullView(false);
  if (event.key === 'Tab' && state.cameraFullView) {
    const controls = Array.from(document.getElementById('camera-call')?.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href]') || []).filter((element) => element.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (first && event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (last && !event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  if (event.key === 'Escape' && state.menuOpen) {
    toggleNavigation(false);
    document.querySelector('.menu-toggle')?.focus();
  }
});

function render() {
  if (state.view !== 'home') state.cameraFullView = false;
  if (state.view !== 'home' && (state.cameraCallActive || state.callStarting || state.cameraBusy)) {
    cancelCallTurn(); stopCameraStream();
    state.cameraCallActive = false; state.cameraActive = false;
    state.cameraFullView = false; stopKitchenDetection();
  }
  const content = state.view === 'auth'
    ? authTemplate()
    : state.view === 'community'
      ? communityTemplate()
      : `
        ${heroTemplate()}
        ${generatorTemplate()}
        ${recipeTemplate()}
        ${galleryTemplate()}
        ${howTemplate()}
      `;

  app.innerHTML = `
    <main>
      ${headerTemplate()}
      ${content}
      ${footerTemplate()}
    </main>
  `;
  bindEvents();
  attachCameraStream();
  updateCallUI();
  applyCameraView();
  renderKitchenDetections();
}

function headerTemplate() {
  const defaultNav = state.view === 'community'
    ? '<button class="nav-link" type="button" data-action="home">Home</button><button class="nav-link active" type="button" data-action="community-feed">Feed</button><button class="nav-cta" type="button" data-action="community-create">Create</button>'
    : '<a href="#generate">Generate</a><button class="nav-link" type="button" data-action="community-feed">Community</button><a href="#how">How it works</a>';

  return `
    <header>
      <a class="brand" href="#" data-action="home" aria-label="Swaad Margdarshak home">
        <span class="brand-symbol"><img class="brand-emblem" src="src/assets/swaad-maargdarshak-logo.png" alt=""></span>
        <strong>Swaad Margdarshak<small>स्वाद मार्गदर्शक</small></strong>
      </a>
      <button class="menu-toggle" type="button" data-action="toggle-menu" aria-expanded="${state.menuOpen}" aria-controls="main-nav" aria-label="Toggle navigation">${icon(state.menuOpen ? 'x' : 'grid')}</button>
      <nav id="main-nav" class="${state.menuOpen ? 'is-open' : ''}" aria-label="Main navigation">
        ${state.view === 'auth' ? '<a href="#" data-action="home">Home</a>' : defaultNav}
        ${state.user ? `
          <span class="user-pill">${escapeHtml(state.user.name)}</span>
          <button class="nav-link" type="button" data-action="logout">Logout</button>
        ` : `
          <button class="nav-link" type="button" data-action="show-login">Login</button>
          <button class="nav-cta" type="button" data-action="show-register">Register</button>
        `}
      </nav>
    </header>
  `;
}

function authTemplate() {
  const isRegister = state.authMode === 'register';
  return `
    <section class="auth-page">
      <div class="auth-copy">
        <p class="eyebrow">${icon('sparkles')} PERSONAL COOKING SPACE</p>
        <h1>${isRegister ? 'Create your Swaad account.' : 'Welcome back to your kitchen.'}</h1>
        <p>${isRegister ? 'Make room for more good food. Create your account and turn everyday ingredients into something delicious.' : 'Your next delicious idea is waiting. Log in to create recipes and explore the community.'}</p>
      </div>
      <form class="auth-panel" data-auth-form="${state.authMode}">
        <div>
          <h2>${isRegister ? 'Register' : 'Login'}</h2>
          <p>${isRegister ? 'Use your name, email, and a strong password.' : 'Use the email and password you registered with.'}</p>
        </div>
        ${isRegister ? `
          <label for="auth-name">Name</label>
          <input id="auth-name" name="name" autocomplete="name" placeholder="Your name" required>
        ` : ''}
        <label for="auth-email">Email</label>
        <input id="auth-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
        <label for="auth-password">Password</label>
        <input id="auth-password" name="password" type="password" autocomplete="${isRegister ? 'new-password' : 'current-password'}" placeholder="At least 8 characters" required>
        ${state.authError ? `<p class="error">${escapeHtml(state.authError)}</p>` : ''}
        <button class="generate-button" type="submit" ${state.authLoading ? 'disabled' : ''}>
          ${icon('sparkles')} ${state.authLoading ? 'Please wait...' : isRegister ? 'Create account' : 'Login'}
        </button>
        <p class="auth-switch">
          ${isRegister ? 'Already have an account?' : 'New here?'}
          <button type="button" data-action="${isRegister ? 'show-login' : 'show-register'}">${isRegister ? 'Login' : 'Register'}</button>
        </p>
      </form>
    </section>
  `;
}

function communityTemplate() {
  if (!state.user) {
    return `
      <section class="community-gate">
        <div>
          <p class="eyebrow">${icon('users')} SWAAD COMMUNITY</p>
          <h1>Share recipes, follow creators, and discover what India is cooking.</h1>
          <p>Login to open the social kitchen for food lovers, home cooks, chefs, and recipe creators.</p>
          <div class="community-gate-actions">
            <button class="generate-button" type="button" data-action="show-login">${icon('user')} Login to Community</button>
            <button class="ghost-button" type="button" data-action="show-register">Create account</button>
          </div>
        </div>
      </section>
    `;
  }

  return `
    <section class="community-shell">
      <div class="community-hero">
        <div>
          <p class="eyebrow">${icon('sparkles')} SWAAD COMMUNITY</p>
          <h1>Swaad Community</h1>
          <p>An Instagram-style food network for recipe stories, reels, creator discovery, and everyday cooking wins.</p>
        </div>
        <button class="nav-cta" type="button" data-action="community-create">${icon('plusSquare')} New post</button>
      </div>
      ${communityNavTemplate()}
      ${communityBodyTemplate()}
      ${recipeModalTemplate()}
      ${followListModalTemplate()}
    </section>
  `;
}

function communityNavTemplate() {
  const items = [
    ['feed', 'Feed', 'home'],
    ['discover', 'Discover', 'compass'],
    ['create', 'Create Post', 'plusSquare'],
    ['reels', 'Reels', 'clapper'],
    ['profile', 'Profile', 'user']
  ];

  return `
    <div class="community-tabs" role="tablist">
      ${items.map(([tab, label, iconName]) => `
        <button class="${state.community.tab === tab ? 'active' : ''}" type="button" data-community-tab="${tab}">
          ${icon(iconName)} <span>${label}</span>
        </button>
      `).join('')}
    </div>
  `;
}

function communityBodyTemplate() {
  if (state.community.tab === 'discover') return discoverTemplate();
  if (state.community.tab === 'create') return createPostTemplate();
  if (state.community.tab === 'reels') return reelsTemplate();
  if (state.community.tab === 'profile') return profileTemplate();
  return feedTemplate();
}

function feedTemplate() {
  const feed = state.community.feed;
  const discover = state.community.discover.data;

  return `
    <div class="community-layout">
      <div class="feed-column">
        ${feed.error ? `<p class="error">${escapeHtml(feed.error)}</p>` : ''}
        ${feed.posts.length ? feed.posts.map(postCardTemplate).join('') : communityEmptyTemplate(
          feed.loading ? 'Loading your feed...' : 'No community posts yet',
          feed.loading ? 'Fetching recipes and creators.' : 'Create the first post or follow creators from Discover.'
        )}
        ${feed.hasMore ? `
          <button class="load-more" type="button" data-action="community-load-more" ${feed.loading ? 'disabled' : ''}>
            ${feed.loading ? 'Loading...' : 'Load more'}
          </button>
        ` : ''}
      </div>
      <aside class="community-sidebar">
        <div class="sidebar-block">
          <div class="sidebar-title"><h3>Trending Creators</h3><button type="button" data-action="community-discover">See all</button></div>
          ${creatorListTemplate(discover?.trendingCreators || [])}
        </div>
        <div class="sidebar-block">
          <div class="sidebar-title"><h3>Popular Recipes</h3><button type="button" data-action="community-discover">Explore</button></div>
          ${miniPostListTemplate(discover?.trendingRecipes || [])}
        </div>
      </aside>
    </div>
  `;
}

function discoverTemplate() {
  const discover = state.community.discover;
  const search = state.community.search;
  const data = discover.data || {};

  return `
    <div class="discover-page">
      <form class="community-search" data-community-search-form>
        <div>
          ${icon('search')}
          <input name="q" value="${escapeAttr(search.q)}" placeholder="Search users, recipes, tags, or ingredients">
        </div>
        <select name="type">
          ${[
            ['all', 'All'],
            ['users', 'Users'],
            ['recipes', 'Recipes'],
            ['tags', 'Tags'],
            ['ingredients', 'Ingredients']
          ].map(([value, label]) => `<option value="${value}" ${search.type === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <button type="submit">${icon('search')}</button>
      </form>
      ${search.error ? `<p class="error">${escapeHtml(search.error)}</p>` : ''}
      ${search.results ? searchResultsTemplate(search.results) : ''}
      ${discover.error ? `<p class="error">${escapeHtml(discover.error)}</p>` : ''}
      <div class="discover-grid">
        <section>
          <div class="section-head compact"><div><p>TRENDING</p><h2>Recipes</h2></div></div>
          ${postGridTemplate(data.trendingRecipes || [], 'recipe')}
        </section>
        <section>
          <div class="section-head compact"><div><p>CREATORS</p><h2>Food voices</h2></div></div>
          ${creatorGridTemplate(data.trendingCreators || [])}
        </section>
        <section>
          <div class="section-head compact"><div><p>REELS</p><h2>Quick bites</h2></div></div>
          ${postGridTemplate(data.popularReels || [], 'reel')}
        </section>
        <section>
          <div class="section-head compact"><div><p>FOR YOU</p><h2>Recommended</h2></div></div>
          ${postGridTemplate(data.recommended || [], 'recipe')}
        </section>
      </div>
      ${discover.loading ? '<p class="community-loading">Loading discovery...</p>' : ''}
    </div>
  `;
}

function searchResultsTemplate(results) {
  const users = results.users || [];
  const posts = results.posts || [];

  return `
    <div class="search-results">
      <div class="sidebar-title"><h3>Search Results</h3><button type="button" data-action="community-clear-search">Clear</button></div>
      ${users.length ? `<div class="creator-strip">${users.map(creatorChipTemplate).join('')}</div>` : ''}
      ${posts.length ? `<div class="compact-post-grid">${posts.map((post) => compactPostTemplate(post)).join('')}</div>` : ''}
      ${!users.length && !posts.length && !state.community.search.loading ? '<p>No matches yet. Try a recipe name, tag, creator, or ingredient.</p>' : ''}
      ${state.community.search.loading ? '<p>Searching...</p>' : ''}
    </div>
  `;
}

function createPostTemplate() {
  const create = state.community.create;
  const isVideo = create.kind !== 'image';

  return `
    <form class="create-post-panel" data-community-post-form>
      <div class="create-preview">
        <div class="post-kind-switch">
          ${[
            ['image', 'Image', 'image'],
            ['video', 'Video', 'video'],
            ['reel', 'Reel', 'clapper']
          ].map(([kind, label, iconName]) => `
            <button type="button" class="${create.kind === kind ? 'active' : ''}" data-create-kind="${kind}">
              ${icon(iconName)} ${label}
            </button>
          `).join('')}
        </div>
        <div class="media-drop ${isVideo ? 'video' : ''}">
          ${create.mediaDataUrl
            ? isVideo
              ? `<video src="${escapeAttr(create.mediaDataUrl)}" controls playsinline></video>`
              : `<img src="${escapeAttr(create.mediaDataUrl)}" alt="">`
            : `<div>${icon(isVideo ? 'video' : 'image')}<span>${isVideo ? 'Add a cooking video or reel' : 'Add a food photo'}</span></div>`}
        </div>
        <label for="community-media-file">Upload media</label>
        <input id="community-media-file" name="mediaFile" type="file" accept="${isVideo ? 'video/*' : 'image/*'}">
        ${create.mediaFileName ? `<p class="mini-label">${escapeHtml(create.mediaFileName)}</p>` : ''}
      </div>
      <div class="create-fields">
        <div>
          <h2>Create Post</h2>
          <p>Share food photos, full tutorials, reels, recipe cards, or quick cooking tips.</p>
        </div>
        <label for="community-caption">Caption</label>
        <textarea id="community-caption" name="caption" rows="4" placeholder="Tell the story behind this dish..."></textarea>
        <label for="community-recipe-title">Recipe title</label>
        <input id="community-recipe-title" name="recipeTitle" placeholder="e.g. Kolhapuri Paneer, Mango Rasam">
        <label for="community-tags">Tags</label>
        <input id="community-tags" name="tags" placeholder="streetfood, quickrecipe, maharashtrian">
        <label for="community-media-url">Media URL</label>
        <input id="community-media-url" name="mediaUrl" placeholder="Optional image/video URL">
        <div class="controls">
          <div>
            <label for="community-time">Cooking time</label>
            <input id="community-time" name="cookingTimeMinutes" type="number" min="0" max="720" placeholder="30">
          </div>
          <div>
            <label for="community-difficulty">Difficulty</label>
            <select id="community-difficulty" name="difficulty">
              ${['Easy', 'Medium', 'Hard', 'Expert'].map((item) => `<option>${item}</option>`).join('')}
            </select>
          </div>
        </div>
        <label for="community-ingredients">Ingredients</label>
        <textarea id="community-ingredients" name="ingredients" rows="4" placeholder="One ingredient per line"></textarea>
        ${create.error ? `<p class="error">${escapeHtml(create.error)}</p>` : ''}
        <button class="generate-button" type="submit" ${create.submitting ? 'disabled' : ''}>
          ${icon('plusSquare')} ${create.submitting ? 'Posting...' : 'Publish Post'}
        </button>
      </div>
    </form>
  `;
}

function reelsTemplate() {
  const reels = state.community.reels;

  return `
    <div class="reels-stage">
      ${reels.error ? `<p class="error">${escapeHtml(reels.error)}</p>` : ''}
      ${reels.items.length ? reels.items.map(reelTemplate).join('') : communityEmptyTemplate(
        reels.loading ? 'Loading reels...' : 'No reels yet',
        reels.loading ? 'Finding quick cooking videos.' : 'Create a reel with a short-form cooking tip.'
      )}
      ${reels.hasMore ? `
        <button class="load-more reels-more" type="button" data-action="community-load-reels" ${reels.loading ? 'disabled' : ''}>
          ${reels.loading ? 'Loading...' : 'More reels'}
        </button>
      ` : ''}
    </div>
  `;
}

function profileTemplate() {
  const profileState = state.community.profile;
  const data = profileState.data;

  if (profileState.loading && !data) return communityEmptyTemplate('Loading profile...', 'Getting creator details.');
  if (profileState.error) return `<p class="error">${escapeHtml(profileState.error)}</p>`;
  if (!data?.profile) return communityEmptyTemplate('Profile not ready', 'Open Community again to refresh your creator profile.');

  const profile = data.profile;
  const tabPosts = data.tabs?.[profileState.tab] || [];

  return `
    <div class="profile-page">
      <div class="profile-head">
        <img src="${escapeAttr(profile.avatarUrl)}" alt="${escapeAttr(profile.username)} avatar">
        <div>
          <div class="profile-title">
            <h2>@${escapeHtml(profile.username)}</h2>
            ${profile.isMe ? '<button class="ghost-button small" type="button" data-action="profile-edit-toggle">Edit</button>' : followButtonTemplate(profile)}
          </div>
          <p>${escapeHtml(profile.bio || 'Sharing food stories and recipes.')}</p>
          <div class="profile-stats">
            <button type="button" data-follow-list="posts"><b>${formatCount(profile.postsCount)}</b><span>Posts</span></button>
            <button type="button" data-follow-list="followers" data-user-id="${escapeAttr(profile.userId)}"><b>${formatCount(profile.followersCount)}</b><span>Followers</span></button>
            <button type="button" data-follow-list="following" data-user-id="${escapeAttr(profile.userId)}"><b>${formatCount(profile.followingCount)}</b><span>Following</span></button>
          </div>
        </div>
      </div>
      ${profile.isMe && state.community.profile.editing ? profileEditTemplate(profile) : ''}
      <div class="profile-tabs">
        ${[
          ['posts', 'Posts', 'grid'],
          ['reels', 'Reels', 'clapper'],
          ['saved', 'Saved', 'bookmark']
        ].map(([tab, label, iconName]) => `
          <button type="button" class="${profileState.tab === tab ? 'active' : ''}" data-profile-tab="${tab}">
            ${icon(iconName)} ${label}
          </button>
        `).join('')}
      </div>
      ${postGridTemplate(tabPosts, profileState.tab === 'reels' ? 'reel' : 'recipe')}
    </div>
  `;
}

function profileEditTemplate(profile) {
  return `
    <form class="profile-edit" data-profile-form>
      <label for="profile-username">Username</label>
      <input id="profile-username" name="username" value="${escapeAttr(profile.username)}">
      <label for="profile-bio">Bio</label>
      <textarea id="profile-bio" name="bio" rows="3">${escapeHtml(profile.bio)}</textarea>
      <label for="profile-avatar">Avatar URL</label>
      <input id="profile-avatar" name="avatarUrl" value="${escapeAttr(profile.avatarUrl)}">
      <button class="generate-button" type="submit">${icon('save')} Save Profile</button>
    </form>
  `;
}

function postCardTemplate(post) {
  return `
    <article class="community-post" data-post-id="${escapeAttr(post.id)}">
      <div class="post-author">
        <button type="button" data-profile-open="${escapeAttr(post.author.userId)}">
          <img src="${escapeAttr(post.author.avatarUrl)}" alt="">
          <span><b>@${escapeHtml(post.author.username)}</b><small>${formatTimeAgo(post.createdAt)}</small></span>
        </button>
        ${followButtonTemplate(post.author)}
      </div>
      ${communityPostMediaTemplate(post)}
      <div class="post-actions">
        <button type="button" class="${post.likedByMe ? 'active' : ''}" data-action="${post.likedByMe ? 'community-unlike' : 'community-like'}" data-post-id="${escapeAttr(post.id)}">${icon('heart')}<span>${formatCount(post.counts.likes)}</span></button>
        <button type="button" data-action="community-comments" data-post-id="${escapeAttr(post.id)}">${icon('message')}<span>${formatCount(post.counts.comments)}</span></button>
        <button type="button" class="${post.savedByMe ? 'active' : ''}" data-action="${post.savedByMe ? 'community-unsave' : 'community-save'}" data-post-id="${escapeAttr(post.id)}">${icon('bookmark')}<span>${formatCount(post.counts.saves)}</span></button>
        <button type="button" data-action="community-share" data-post-id="${escapeAttr(post.id)}">${icon('send')}<span>${formatCount(post.counts.shares)}</span></button>
      </div>
      <div class="post-copy">
        ${post.recipeTitle ? `<h3>${escapeHtml(post.recipeTitle)}</h3>` : ''}
        ${post.caption ? `<p>${escapeHtml(post.caption)}</p>` : ''}
        ${post.tags?.length ? `<div class="post-tags">${post.tags.map((tag) => `<button type="button" data-search-tag="${escapeAttr(tag)}">#${escapeHtml(tag)}</button>`).join('')}</div>` : ''}
      </div>
      ${recipeCardTemplate(post)}
      ${state.community.comments.postId === post.id ? commentsPanelTemplate(post) : ''}
    </article>
  `;
}

function communityPostMediaTemplate(post) {
  if (post.media?.type === 'video') {
    return `
      <div class="post-media ${post.kind === 'reel' ? 'reel-media' : ''}">
        <video src="${escapeAttr(post.media.url)}" ${post.media.thumbnailUrl ? `poster="${escapeAttr(post.media.thumbnailUrl)}"` : ''} controls playsinline preload="metadata"></video>
      </div>
    `;
  }

  return `
    <div class="post-media">
      <img src="${escapeAttr(post.media?.url || '')}" alt="${escapeAttr(post.media?.altText || post.recipeTitle || 'Food post')}">
    </div>
  `;
}

function recipeCardTemplate(post) {
  const recipe = post.recipe || {};
  const hasRecipe = post.recipeTitle || recipe.name || recipe.ingredients?.length || recipe.cookingTimeMinutes || recipe.difficulty;
  if (!hasRecipe) return '';

  return `
    <button class="recipe-card" type="button" data-action="community-recipe-open" data-post-id="${escapeAttr(post.id)}">
      <span>${icon('chef')}</span>
      <strong>${escapeHtml(recipe.name || post.recipeTitle || 'Recipe details')}</strong>
      <small>
        ${recipe.cookingTimeMinutes ? `${recipe.cookingTimeMinutes} min` : 'Tap for details'}
        ${recipe.difficulty ? ` · ${escapeHtml(recipe.difficulty)}` : ''}
      </small>
    </button>
  `;
}

function commentsPanelTemplate(post) {
  const comments = state.community.comments;

  return `
    <div class="comments-panel">
      <div class="sidebar-title">
        <h3>Comments</h3>
        <button type="button" data-action="community-comments-close">Close</button>
      </div>
      ${comments.error ? `<p class="error">${escapeHtml(comments.error)}</p>` : ''}
      <div class="comment-list">
        ${comments.items.length ? comments.items.map(commentTemplate).join('') : `<p>${comments.loading ? 'Loading comments...' : 'Start the conversation.'}</p>`}
      </div>
      <form class="comment-form" data-comment-form data-post-id="${escapeAttr(post.id)}">
        ${comments.replyTo ? `<p>Replying to a comment <button type="button" data-action="community-reply-clear">Cancel</button></p>` : ''}
        <input name="text" placeholder="${comments.replyTo ? 'Write a reply...' : 'Add a comment...'}" required>
        <button type="submit">${icon('send')}</button>
      </form>
    </div>
  `;
}

function commentTemplate(comment) {
  return `
    <div class="comment ${comment.parentId ? 'reply' : ''}">
      <img src="${escapeAttr(comment.author.avatarUrl)}" alt="">
      <div>
        <p><b>@${escapeHtml(comment.author.username)}</b> ${escapeHtml(comment.text)}</p>
        <button type="button" data-comment-reply="${escapeAttr(comment.id)}">Reply</button>
      </div>
    </div>
  `;
}

function reelTemplate(post) {
  return `
    <article class="reel-card">
      <video src="${escapeAttr(post.media?.url || '')}" ${post.media?.thumbnailUrl ? `poster="${escapeAttr(post.media.thumbnailUrl)}"` : ''} controls playsinline loop preload="metadata"></video>
      <div class="reel-overlay">
        <div>
          <button type="button" data-profile-open="${escapeAttr(post.author.userId)}"><img src="${escapeAttr(post.author.avatarUrl)}" alt=""> @${escapeHtml(post.author.username)}</button>
          <h3>${escapeHtml(post.recipeTitle || 'Quick recipe')}</h3>
          <p>${escapeHtml(post.caption || '')}</p>
          ${followButtonTemplate(post.author)}
        </div>
        <div class="reel-actions">
          <button type="button" class="${post.likedByMe ? 'active' : ''}" data-action="${post.likedByMe ? 'community-unlike' : 'community-like'}" data-post-id="${escapeAttr(post.id)}">${icon('heart')}<span>${formatCount(post.counts.likes)}</span></button>
          <button type="button" data-action="community-comments" data-post-id="${escapeAttr(post.id)}">${icon('message')}<span>${formatCount(post.counts.comments)}</span></button>
          <button type="button" data-action="community-share" data-post-id="${escapeAttr(post.id)}">${icon('send')}</button>
        </div>
      </div>
      ${state.community.comments.postId === post.id ? commentsPanelTemplate(post) : ''}
    </article>
  `;
}

function postGridTemplate(posts, mode = 'recipe') {
  if (!posts.length) return communityEmptyTemplate('Nothing here yet', 'Fresh community content will appear here.');

  return `
    <div class="${mode === 'reel' ? 'reel-grid' : 'compact-post-grid'}">
      ${posts.map(compactPostTemplate).join('')}
    </div>
  `;
}

function compactPostTemplate(post) {
  return `
    <button class="compact-post" type="button" data-action="community-recipe-open" data-post-id="${escapeAttr(post.id)}">
      ${post.media?.type === 'video'
        ? `<video src="${escapeAttr(post.media.url)}" muted playsinline preload="metadata"></video>`
        : `<img src="${escapeAttr(post.media?.url || '')}" alt="">`}
      <span>${post.kind === 'reel' ? icon('clapper') : icon('chef')} ${escapeHtml(post.recipeTitle || post.caption || 'Community post')}</span>
    </button>
  `;
}

function miniPostListTemplate(posts) {
  if (!posts.length) return '<p class="mini-empty">No popular recipes yet.</p>';
  return posts.slice(0, 4).map((post) => `
    <button class="mini-post" type="button" data-action="community-recipe-open" data-post-id="${escapeAttr(post.id)}">
      ${post.media?.type === 'video' ? icon('video') : `<img src="${escapeAttr(post.media?.url || '')}" alt="">`}
      <span><b>${escapeHtml(post.recipeTitle || 'Recipe')}</b><small>${formatCount(post.counts.likes)} likes</small></span>
    </button>
  `).join('');
}

function creatorListTemplate(creators) {
  if (!creators.length) return '<p class="mini-empty">Creators appear after posts and follows.</p>';
  return creators.slice(0, 5).map(creatorRowTemplate).join('');
}

function creatorGridTemplate(creators) {
  if (!creators.length) return communityEmptyTemplate('No creators yet', 'Creators appear as the community grows.');
  return `<div class="creator-grid">${creators.map(creatorChipTemplate).join('')}</div>`;
}

function creatorRowTemplate(profile) {
  return `
    <div class="creator-row">
      <button type="button" data-profile-open="${escapeAttr(profile.userId)}"><img src="${escapeAttr(profile.avatarUrl)}" alt=""><span><b>@${escapeHtml(profile.username)}</b><small>${formatCount(profile.followersCount)} followers</small></span></button>
      ${followButtonTemplate(profile)}
    </div>
  `;
}

function creatorChipTemplate(profile) {
  return `
    <div class="creator-chip">
      <button type="button" data-profile-open="${escapeAttr(profile.userId)}">
        <img src="${escapeAttr(profile.avatarUrl)}" alt="">
        <b>@${escapeHtml(profile.username)}</b>
        <span>${formatCount(profile.postsCount)} posts</span>
      </button>
      ${followButtonTemplate(profile)}
    </div>
  `;
}

function followButtonTemplate(profile) {
  if (!profile || profile.isMe) return '';
  return `
    <button class="follow-button ${profile.followedByMe ? 'following' : ''}" type="button" data-action="${profile.followedByMe ? 'community-unfollow' : 'community-follow'}" data-user-id="${escapeAttr(profile.userId)}">
      ${profile.followedByMe ? 'Following' : 'Follow'}
    </button>
  `;
}

function recipeModalTemplate() {
  const post = findCommunityPost(state.community.recipePostId);
  if (!post) return '';

  const recipe = post.recipe || {};

  return `
    <div class="community-modal" role="dialog" aria-modal="true">
      <div class="modal-panel recipe-details">
        <button class="modal-close" type="button" data-action="community-recipe-close">${icon('x')}</button>
        <div class="modal-media">${communityPostMediaTemplate(post)}</div>
        <div>
          <p class="eyebrow">${icon('chef')} RECIPE CARD</p>
          <h2>${escapeHtml(recipe.name || post.recipeTitle || 'Recipe details')}</h2>
          <p>${escapeHtml(post.caption || recipe.notes || '')}</p>
          <div class="badges dark">
            ${recipe.cookingTimeMinutes ? `<span>${icon('clock')}${recipe.cookingTimeMinutes} min</span>` : ''}
            ${recipe.difficulty ? `<span>${icon('chef')}${escapeHtml(recipe.difficulty)}</span>` : ''}
            ${post.tags?.slice(0, 3).map((tag) => `<span>#${escapeHtml(tag)}</span>`).join('') || ''}
          </div>
          ${recipe.ingredients?.length ? `
            <h3>Ingredients</h3>
            <ul class="ingredient-list">
              ${recipe.ingredients.map((item) => `<li><b>${escapeHtml(item)}</b></li>`).join('')}
            </ul>
          ` : ''}
        </div>
      </div>
    </div>
  `;
}

function followListModalTemplate() {
  const list = state.community.followList;
  if (!list) return '';

  return `
    <div class="community-modal" role="dialog" aria-modal="true">
      <div class="modal-panel follow-list-panel">
        <button class="modal-close" type="button" data-action="community-follow-list-close">${icon('x')}</button>
        <h2>${escapeHtml(list.title)}</h2>
        ${list.loading ? '<p>Loading...</p>' : ''}
        ${list.error ? `<p class="error">${escapeHtml(list.error)}</p>` : ''}
        <div class="follow-list">
          ${(list.users || []).map(creatorRowTemplate).join('') || '<p>No users here yet.</p>'}
        </div>
      </div>
    </div>
  `;
}

function communityEmptyTemplate(title, copy) {
  return `
    <div class="community-empty">
      <span>${icon('chef')}</span>
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(copy)}</p>
    </div>
  `;
}

function heroTemplate() {
  return `
    <section class="hero">
      <div class="hero-copy">
        <div class="eyebrow">${icon('sparkles')} YOUR EVERYDAY COOKING COMPANION</div>
        <h1>Cook anything with <em>what you have.</em></h1>
        <p>Tell Swaad Margdarshak what's in your pantry. Get a custom recipe in your language, paired with the right YouTube tutorial.</p>
        <div class="hero-actions"><a class="primary-link" href="#generate">${icon('chef')} Let's cook something</a><a class="secondary-link" href="#inspiration">Find inspiration</a></div>
        <div class="hero-points">
          <span>${icon('globe')}10+ languages</span>
          <span>${icon('video')}Video tutorials</span>
          <span>${icon('sparkles')}Free to try</span>
        </div>
      </div>
      <div class="hero-art">
        <img src="https://images.unsplash.com/photo-1585937421612-70a008356fbe?auto=format&fit=crop&w=1200&q=85" alt="Indian meal thali with curry, rice, and naan">
        <span class="floating top">${icon('leaf')} Your pantry. Your possibilities.</span>
        <span class="floating bottom">${icon('chef')} <span><b>A little inspiration. A great meal.</b><small>Made for your ingredients & your taste</small></span></span>
      </div>
    </section>
  `;
}

function generatorTemplate() {
  return `
    <section id="generate" class="generate-grid">
      <div class="generator-panel">
        <div class="panel-title">
          <span>${icon('chef')}</span>
          <div>
            <h2>What's in your kitchen?</h2>
            <p>Add what you have. Our AI fills in the staples.</p>
          </div>
        </div>

        <label for="ingredient-input">Ingredients <span class="ingredient-count">${state.ingredients.length} added</span></label>
        <div class="add-row">
          <input id="ingredient-input" value="${escapeAttr(state.ingredientDraft)}" placeholder="e.g. Paneer, Spinach, Garlic..." aria-describedby="ingredient-hint" maxlength="300">
          <button type="button" data-action="add">${icon('plus')} Add</button>
        </div>
        <div class="chips">
          ${state.ingredients.map((item) => `<button type="button" class="chip" data-remove="${escapeAttr(item)}" aria-label="Remove ${escapeAttr(item)}">${escapeHtml(item)}${icon('x')}</button>`).join('')}
        </div>
        <p id="ingredient-hint" class="input-hint">Add one ingredient or a few separated by commas. Press Enter to add.</p>
        <p class="mini-label">Quick add:</p>
        <div class="quick-adds">
          ${quickAdds.map((item) => { const added = state.ingredients.some((ingredient) => ingredient.toLowerCase() === item.toLowerCase()); return `<button type="button" class="${added ? 'selected' : ''}" data-quick="${escapeAttr(item)}" aria-pressed="${added}">${icon(added ? 'check' : 'plus')}${escapeHtml(item)}</button>`; }).join('')}
        </div>

        <label for="dish-input">Specific dish <span>(optional)</span></label>
        <input id="dish-input" value="${escapeAttr(state.dish)}" placeholder="e.g. Dal Makhani, Pasta, Biryani...">

        <div class="controls">
          <div>
            <label for="language-input">Language</label>
            <select id="language-input">${languages.map(([value, label]) => `<option value="${value}" ${state.language === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
          </div>
          <div>
            <label id="servings-label">Servings</label>
            <div class="stepper" role="group" aria-labelledby="servings-label">
              <button type="button" data-action="serving-minus" aria-label="Fewer servings" ${state.servings <= 1 ? 'disabled' : ''}>${icon('minus')}</button>
              <strong aria-live="polite">${state.servings}</strong>
              <button type="button" data-action="serving-plus" aria-label="More servings" ${state.servings >= 12 ? 'disabled' : ''}>${icon('plus')}</button>
            </div>
          </div>
          <div>
            <label for="diet-input">Diet</label>
            <select id="diet-input">${diets.map((item) => `<option ${state.diet === item ? 'selected' : ''}>${item}</option>`).join('')}</select>
          </div>
        </div>

        ${state.error ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>` : ''}
        ${statusTemplate()}
        ${!state.user ? `<p class="auth-required">${icon('user')} Your kitchen, personalized. Log in to generate a recipe.</p>` : ''}
        <button type="button" class="generate-button" data-action="generate" aria-busy="${state.loading}" ${state.loading || (state.user && !state.ingredients.length && !state.dish.trim()) ? 'disabled' : ''}>
          ${state.loading ? '<span class="loading-spinner" aria-hidden="true"></span>' : icon('sparkles')} ${state.loading ? 'Cooking up ideas...' : state.user ? 'Generate my recipe' : 'Log in & start cooking'}
        </button>
        <p id="recipe-progress" role="status" class="input-hint">${escapeHtml(state.recipeStatus)}</p>
        ${state.loading ? '<button type="button" class="ghost-button" data-action="cancel-recipe">Cancel generation</button>' : ''}
      </div>

      <div class="feature-grid">
        <div class="feature-intro"><p class="section-kicker">LESS GUESSWORK. MORE GOOD FOOD.</p><h2>A helping hand <br>in your kitchen.</h2><p>From the first ingredient to the final garnish, make every meal feel a little easier.</p></div>
        ${featureTemplate('flame', 'Zero Waste', 'Cook with what you have. Stop the spoil.')}
        ${featureTemplate('leaf', 'Diet Aware', 'Vegetarian, non-vegetarian, vegan, and Jain preferences.')}
        ${featureTemplate('chef', 'Step-by-step', 'Clean chronological roadmaps, no fluff.', true)}
        ${featureTemplate('sparkles', 'Watch & Cook', 'Matching YouTube tutorials, side by side.', true)}
      </div>
    </section>
  `;
}

function statusTemplate() {
  if (!state.integrations && !state.warnings.length) return '';
  const ollama = state.integrations?.ollama || 'checking';
  const youtube = state.integrations?.youtube || 'checking';
  return `
    <div class="status-panel">
      <span class="${ollama === 'live' ? 'live' : 'fallback'}">${ollama === 'live' ? 'Recipe generated' : 'AI unavailable'}</span>
      <span class="${youtube === 'referenced' ? 'live' : 'fallback'}">${youtube === 'referenced' ? 'Recipe descriptions referenced' : 'YouTube tutorials: ' + youtube}</span>
      ${state.warnings.length ? `<p>${escapeHtml(state.warnings.join(' | '))}</p>` : ''}
    </div>
  `;
}

function featureTemplate(name, title, copy, wide = false) {
  return `<article class="feature ${wide ? 'wide' : ''}"><span>${icon(name)}</span><h3>${title}</h3><p>${copy}</p></article>`;
}

function recipeTemplate() {
  if (!state.recipe) {
    return `
      <section id="recipe" class="recipe-shell empty-recipe">
        <span class="empty-icon">${icon('utensils')}</span><div><p>YOUR NEXT GREAT MEAL STARTS HERE</p>
        <h2>A few ingredients. Endless possibilities.</h2><span>Add your pantry ingredients above to create your own recipe.</span></div><a class="ghost-button" href="#generate">Build my recipe</a>
      </section>
    `;
  }

  const recipe = state.recipe;
  const youtubeUrl = state.videos[0]?.url || `https://www.youtube.com/results?search_query=${encodeURIComponent(recipe.youtubeSearch)}`;

  return `
    <section id="recipe" class="recipe-shell">
      <div class="recipe-hero">
        <p>YOUR AI RECIPE</p>
        <h2>${escapeHtml(recipe.title)}</h2>
        <em>${escapeHtml(recipe.subtitle)}</em>
        <div class="badges">
          <span>${icon('clock')}${recipe.timeMinutes} min</span>
          <span>${icon('users')}${recipe.servings} servings</span>
          <span>${icon('chef')}${escapeHtml(recipe.difficulty)}</span>
        </div>
        <button class="ghost-button copy-recipe" type="button" data-action="copy-recipe">${icon('copy')} ${state.copyStatus || 'Copy recipe'}</button>
        <span class="sr-only" role="status">${state.copyStatus}</span>
      </div>
      <div class="recipe-body">
        <div>
          <h3>Ingredients</h3><p class="checklist-hint">Tap each ingredient as you gather it.</p>
          <ul class="ingredient-list">
            ${(recipe.ingredients || []).map((item, index) => `<li><label class="ingredient-check ${state.checkedIngredients.includes(index) ? 'is-done' : ''}"><input type="checkbox" data-ingredient-check="${index}" ${state.checkedIngredients.includes(index) ? 'checked' : ''}><b>${escapeHtml(item.name)}</b><span>${escapeHtml(item.quantity)}</span></label></li>`).join('')}
          </ul>
          <div class="staples">
            <p>FROM YOUR PANTRY (AUTO-ADDED)</p>
            <span>${escapeHtml((recipe.autoAddedStaples || []).join(' · '))}</span>
          </div>
        </div>
        <div>
          <div class="method-heading"><h3>Let's get cooking</h3><span role="status">${state.completedSteps.length} / ${(recipe.steps || []).length} complete</span></div>
          <progress class="cooking-progress" value="${state.completedSteps.length}" max="${Math.max(1, (recipe.steps || []).length)}" aria-label="Cooking progress"></progress>
          <ol class="method-list">
            ${(recipe.steps || []).map((step, index) => `<li class="${state.completedSteps.includes(index) ? 'is-done' : ''}"><button type="button" class="step-check" data-step-check="${index}" aria-label="${state.completedSteps.includes(index) ? 'Mark incomplete' : 'Complete'}: step ${index + 1}" aria-pressed="${state.completedSteps.includes(index)}">${state.completedSteps.includes(index) ? icon('check') : index + 1}</button><div>${escapeHtml(step)}</div></li>`).join('')}
          </ol>
          ${recipe.steps?.length && state.completedSteps.length === recipe.steps.length ? '<p class="cooking-done" role="status">All done! Serve it up and enjoy your creation.</p>' : ''}
          <div class="tip">${icon('sparkles')}<div><b>CHEF'S TIP</b><p>${escapeHtml(recipe.chefTip)}</p></div></div>
        </div>
      </div>
      <div class="recipe-evidence">
        <h3>Before you start</h3>
        ${recipe.missingIngredients?.length ? `<p><b>Also needed:</b> ${recipe.missingIngredients.map((item) => `${escapeHtml(item.name)} (${escapeHtml(item.quantity)})`).join(', ')}</p>` : ''}
        ${(recipe.assumptions || []).map((item) => `<p>${escapeHtml(item)}</p>`).join('')}
        ${(recipe.safetyNotes || []).map((item) => `<p>${escapeHtml(item)}</p>`).join('')}
        <p>${escapeHtml(recipe.grounding?.label || 'Generated from culinary knowledge; verify ingredients and equipment before starting.')}</p>
        ${recipe.references?.length ? `<ul>${recipe.references.map((source) => `<li><a href="${escapeAttr(source.url)}" target="_blank" rel="noreferrer">${escapeHtml(source.title)} - ${escapeHtml(source.channelTitle)}</a><span> Published description used; video not watched.</span></li>`).join('')}</ul>` : ''}
      </div>
      <div id="camera-call" class="camera-assistant ${state.cameraFullView ? 'camera-full-view' : ''}" role="${state.cameraFullView ? 'dialog' : 'region'}" aria-label="Cooking video call" ${state.cameraFullView ? 'aria-modal="true"' : ''}>
        <div class="camera-copy">
          <span>${icon('camera')}</span>
          <div>
            <h3>AI Video Call Guide</h3>
            <p>Ask a cooking question or show what you're working with. For small chillies, spices, and labels, hold them close in good light and use Inspect camera.</p>
          </div>
        </div>
        <div class="camera-stage" id="camera-stage">
          <video id="camera-preview" autoplay muted playsinline></video>
          <div class="camera-placeholder ${state.cameraActive ? 'hidden' : ''}">
            ${icon('camera')}
            <span>Camera preview</span>
          </div>
        </div>
        <div class="camera-controls">
          <button id="call-toggle" type="button" class="camera-button primary ${state.cameraCallActive ? 'live' : ''}" data-action="${state.cameraCallActive ? 'stop-camera' : 'start-camera'}">
            ${icon(state.cameraCallActive ? 'phoneOff' : 'phone')} ${state.cameraCallActive ? 'End AI Call' : 'Start AI Video Call'}
          </button>
          <button type="button" class="camera-button" data-action="inspect-camera" ${!state.cameraCallActive ? 'disabled' : ''}>${icon('search')} Inspect camera</button>
          <button type="button" class="camera-button" data-action="interrupt-call" ${!state.cameraCallActive ? 'disabled' : ''}>${icon('mic')} Ask another question</button>
          <button id="camera-view-toggle" type="button" class="camera-button" data-action="camera-full-view" aria-pressed="${state.cameraFullView}">${state.cameraFullView ? 'Exit full camera view' : 'Full camera view'}</button>
          <span id="camera-status" class="call-status ${state.cameraListening ? 'listening' : ''}" role="status">
            ${state.callPreparing ? 'Warming up your cooking companion…' : state.callReady ? 'Companion ready' : 'Camera and mic start when the call begins'}
          </span>
        </div>
        <div class="camera-options">
          <label><input id="camera-open-full" type="checkbox" ${state.cameraOpenFull ? 'checked' : ''}> Open full camera view when the call starts</label>
          <label><input id="camera-auto-detect" type="checkbox" ${state.autoDetect ? 'checked' : ''}> Detect visible ingredients during the call</label>
          <p id="detection-status" role="status">${escapeHtml(state.detectionStatus)}</p>
          <div id="detection-inventory" class="detection-inventory"></div>
          <div id="detection-snapshot" class="detection-snapshot" hidden><img id="detection-image" alt="Last analyzed camera snapshot"><svg id="detection-overlay" class="detection-overlay" aria-label="Possible kitchen objects in the analyzed snapshot" preserveAspectRatio="none"></svg></div>
          <p class="camera-help">Detection labels are suggestions. Show one item close up for lookalikes, herbs, spices or unclear packaging.</p>
        </div>
        <form class="call-question" data-call-question-form>
          <label for="call-question">Ask your cooking companion</label><div class="add-row"><input id="call-question" name="question" maxlength="1000" placeholder="e.g. Can I use curd instead of cream?" required><button type="submit">Ask chef</button></div>
          <p>Typed questions also work without a camera or microphone. Visual recognition depends on the camera view; the guide will ask when something is unclear.</p>
        </form>
        <div class="camera-response">
          <p id="camera-transcript">${state.cameraTranscript ? `<b>You:</b> ${escapeHtml(state.cameraTranscript)}` : ''}</p>
          <p id="camera-reply" aria-live="off">${escapeHtml(state.cameraReply)}</p>
          <p id="camera-error" class="error" role="alert">${escapeHtml(state.cameraError)}</p>
          <p id="voice-status" role="status">${escapeHtml(state.voiceStatus)}</p>
          <div id="transcript-confirmation" ${state.pendingTranscript ? '' : 'hidden'}><p>I’m not sure I heard that correctly. Check the question field, or listen again.</p><button type="button" class="camera-button" data-action="confirm-transcript">Send heard question</button><button type="button" class="camera-button" data-action="retry-transcript">Listen again</button></div>
          <small id="camera-latency">${escapeHtml(state.cameraLatency)}</small>
        </div>
      </div>
      <div class="video-section">
        <div class="video-head">
          <div><span>${icon('video')}</span><div><h3>Watch tutorials</h3><p>Matching videos from YouTube</p></div></div>
          <a href="${escapeAttr(youtubeUrl)}" target="_blank" rel="noreferrer">View all on YouTube ${icon('external')}</a>
        </div>
        ${videoListTemplate(recipe.youtubeSearch)}
        <p class="search-line">Search: "${escapeHtml(recipe.youtubeSearch)}"</p>
      </div>
    </section>
  `;
}

function videoListTemplate(searchQuery) {
  if (!state.videos.length) {
    return `
      <div class="video-empty">
        <span>${icon('video')}</span>
        <h4>No tutorial thumbnails found</h4>
        <p>Open YouTube search results for the closest recipe match.</p>
        <a href="https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery)}" target="_blank" rel="noreferrer">Search on YouTube ${icon('external')}</a>
      </div>
    `;
  }

  return `
    <div class="video-list">
      ${state.videos.map((video) => `
        <a class="video-card" href="${escapeAttr(video.url)}" target="_blank" rel="noreferrer">
          <div class="video-poster">
            ${video.thumbnail ? `<img src="${escapeAttr(video.thumbnail)}" alt="">` : `<span class="video-thumb">${icon('video')}</span>`}
            <span class="play-badge">${icon('video')}</span>
          </div>
          <div class="video-card-body">
            <h4>${escapeHtml(video.title)}</h4>
            <p>${escapeHtml(video.channelTitle)}</p>
            <span>Open on YouTube ${icon('external')}</span>
          </div>
        </a>
      `).join('')}
    </div>
  `;
}

function galleryTemplate() {
  return `
    <section id="inspiration" class="gallery">
      <div class="section-head">
        <div><p>A LITTLE INSPIRATION</p><h2>What sounds good today?</h2></div>
        <span>Pick a starting point. We'll fill your ingredient list, and you can make it your own.</span>
      </div>
      <div class="gallery-grid">
        ${recipePresets.map((preset, index) => `<article><button type="button" class="preset-card" data-preset="${index}" aria-label="Try ${escapeAttr(preset.title)}"><img src="${preset.image}" alt="${escapeAttr(preset.title)}" loading="lazy"><div><small>${preset.tag}</small><h3>${preset.title}</h3><span>Try these ingredients ${icon('plus')}</span></div></button></article>`).join('')}
      </div>
    </section>
  `;
}

function howTemplate() {
  return `
    <section id="how" class="how">
      <p>HOW IT WORKS</p>
      <h2>Three steps from pantry to plate</h2>
      <div class="steps">
        <article><strong>01</strong><h3>List your ingredients</h3><p>Type what's in your fridge or pantry. The AI handles staples like oil, water, and basic spices.</p></article>
        <article><strong>02</strong><h3>Pick language & diet</h3><p>Choose from 10+ regional languages and dietary filters including vegetarian, vegan, and Jain.</p></article>
        <article><strong>03</strong><h3>Cook with confidence</h3><p>Get a localized recipe with timings, scaled portions, and a matching YouTube tutorial.</p></article>
      </div>
    </section>
  `;
}

function footerTemplate() {
  return `<footer><b>Swaad Margdarshak</b><span>Cook smarter, waste less.</span><span>Powered by AI · Made with love for home cooks</span></footer>`;
}

function bindEvents() {
  const ingredientInput = document.getElementById('ingredient-input');
  const dishInput = document.getElementById('dish-input');
  const languageInput = document.getElementById('language-input');
  const dietInput = document.getElementById('diet-input');

  ingredientInput?.addEventListener('input', (event) => state.ingredientDraft = event.target.value);
  ingredientInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); addIngredient(ingredientInput.value); }
  });
  dishInput?.addEventListener('input', (event) => {
    state.dish = event.target.value;
    if (dietInput) dietInput.value = state.diet;
    const generateButton = document.querySelector('[data-action="generate"]');
    if (generateButton) generateButton.disabled = state.loading || Boolean(state.user && !state.ingredients.length && !state.dish.trim());
  });
  languageInput?.addEventListener('change', (event) => {
    state.language = event.target.value;
    if (state.cameraCallActive) { cancelCallTurn(); listenDuringCall(); }
  });
  document.getElementById('camera-open-full')?.addEventListener('change', (event) => { state.cameraOpenFull = event.target.checked; });
  document.getElementById('camera-auto-detect')?.addEventListener('change', (event) => {
    state.autoDetect = event.target.checked;
    if (state.autoDetect && state.cameraCallActive) scheduleKitchenDetection(100);
    else stopKitchenDetection();
  });
  dietInput?.addEventListener('change', (event) => state.diet = event.target.value);

  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', (event) => {
      const action = button.dataset.action;
      if (action === 'toggle-menu') { toggleNavigation(!state.menuOpen); return; }
      state.menuOpen = false;
      if (handleCommunityAction(action, button, event)) return;
      if (action === 'home') {
        event.preventDefault();
        state.view = 'home';
        state.authError = '';
        render();
      }
      if (action === 'show-login') showAuth('login');
      if (action === 'show-register') showAuth('register');
      if (action === 'logout') logout();
      if (action === 'add') addIngredient(ingredientInput.value);
      if (action === 'serving-minus') updateServings(-1);
      if (action === 'serving-plus') updateServings(1);
      if (action === 'generate') generateRecipe();
      if (action === 'cancel-recipe') cancelRecipeGeneration();
      if (action === 'start-camera') startAiVideoCall();
      if (action === 'stop-camera') stopAiVideoCall();
      if (action === 'inspect-camera') processCameraMessage('Inspect the current frame. Identify clearly visible ingredients, chillies, utensils and kitchen items, with positions. Say what is unclear; do not assume objects are present.', 'inspect');
      if (action === 'interrupt-call') { cancelCallTurn(); listenDuringCall(); }
      if (action === 'camera-full-view') setCameraFullView(!state.cameraFullView);
      if (action === 'confirm-transcript') { const question = document.getElementById('call-question')?.value || state.pendingTranscript; if (question.trim()) processCameraMessage(question.trim()); }
      if (action === 'retry-transcript') { state.pendingTranscript = ''; updateCallUI(); listenDuringCall(); }
      if (action === 'copy-recipe') copyRecipe();
    });
  });

  document.querySelectorAll('[data-remove]').forEach((button) => {
    button.addEventListener('click', () => {
      state.ingredients = state.ingredients.filter((item) => item !== button.dataset.remove);
      render();
    });
  });

  document.querySelectorAll('[data-quick]').forEach((button) => {
    button.addEventListener('click', () => {
      const existing = state.ingredients.find((item) => item.toLowerCase() === button.dataset.quick.toLowerCase());
      if (existing) { state.ingredients = state.ingredients.filter((item) => item !== existing); render(); }
      else addIngredient(button.dataset.quick);
    });
  });

  document.querySelectorAll('[data-preset]').forEach((button) => button.addEventListener('click', () => {
    const preset = recipePresets[Number(button.dataset.preset)];
    state.ingredients = [...preset.ingredients];
    state.dish = preset.dish;
    state.ingredientDraft = '';
    state.diet = preset.diet || 'Vegetarian';
    state.error = '';
    render();
    document.getElementById('generate')?.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
    document.getElementById('dish-input')?.focus({ preventScroll: true });
  }));
  document.querySelectorAll('[data-ingredient-check]').forEach((input) => input.addEventListener('change', () => {
    const index = Number(input.dataset.ingredientCheck);
    state.checkedIngredients = input.checked ? [...new Set([...state.checkedIngredients, index])] : state.checkedIngredients.filter((item) => item !== index);
    input.closest('label').classList.toggle('is-done', input.checked);
  }));
  document.querySelectorAll('[data-step-check]').forEach((button) => button.addEventListener('click', () => {
    const index = Number(button.dataset.stepCheck);
    state.completedSteps = state.completedSteps.includes(index) ? state.completedSteps.filter((item) => item !== index) : [...state.completedSteps, index];
    render();
    document.querySelector(`[data-step-check="${index}"]`)?.focus({ preventScroll: true });
  }));
  document.querySelectorAll('#main-nav a[href^="#"]').forEach((link) => link.addEventListener('click', () => {
    toggleNavigation(false);
  }));

  document.querySelector('[data-call-question-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = document.getElementById('call-question');
    const message = input.value.trim();
    if (message) { input.value = ''; processCameraMessage(message); }
  });

  document.querySelector('[data-auth-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitAuth(new FormData(event.currentTarget));
  });

  document.querySelectorAll('[data-community-tab]').forEach((button) => {
    button.addEventListener('click', () => showCommunity(button.dataset.communityTab));
  });

  document.querySelectorAll('[data-create-kind]').forEach((button) => {
    button.addEventListener('click', () => {
      state.community.create.kind = button.dataset.createKind;
      state.community.create.mediaDataUrl = '';
      state.community.create.mediaFileName = '';
      render();
    });
  });

  document.querySelectorAll('[data-profile-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      state.community.profile.tab = button.dataset.profileTab;
      render();
    });
  });

  document.querySelectorAll('[data-profile-open]').forEach((button) => {
    button.addEventListener('click', () => openCommunityProfile(button.dataset.profileOpen));
  });

  document.querySelectorAll('[data-search-tag]').forEach((button) => {
    button.addEventListener('click', () => {
      state.community.search.q = button.dataset.searchTag;
      state.community.search.type = 'tags';
      showCommunity('discover');
      searchCommunity();
    });
  });

  document.querySelectorAll('[data-comment-reply]').forEach((button) => {
    button.addEventListener('click', () => {
      state.community.comments.replyTo = button.dataset.commentReply;
      render();
    });
  });

  document.querySelectorAll('[data-follow-list]').forEach((button) => {
    button.addEventListener('click', () => {
      const listType = button.dataset.followList;
      if (listType === 'posts') return;
      loadFollowList(button.dataset.userId, listType);
    });
  });

  document.querySelector('[data-community-post-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitCommunityPost(new FormData(event.currentTarget));
  });

  document.querySelector('[data-community-search-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    state.community.search.q = String(formData.get('q') || '').trim();
    state.community.search.type = formData.get('type') || 'all';
    searchCommunity();
  });

  document.querySelector('[data-comment-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitCommunityComment(new FormData(event.currentTarget), event.currentTarget.dataset.postId);
  });

  document.querySelector('[data-profile-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitCommunityProfile(new FormData(event.currentTarget));
  });

  document.getElementById('community-media-file')?.addEventListener('change', handleCommunityMediaFile);
}

function handleCommunityAction(action, element, event) {
  const communityActions = new Set([
    'community-feed',
    'community-discover',
    'community-create',
    'community-reels',
    'community-profile',
    'community-load-more',
    'community-load-reels',
    'community-like',
    'community-unlike',
    'community-save',
    'community-unsave',
    'community-share',
    'community-comments',
    'community-comments-close',
    'community-reply-clear',
    'community-recipe-open',
    'community-recipe-close',
    'community-clear-search',
    'community-follow',
    'community-unfollow',
    'community-follow-list-close',
    'profile-edit-toggle'
  ]);

  if (!communityActions.has(action)) return false;
  event?.preventDefault();

  if (action === 'community-feed') showCommunity('feed');
  if (action === 'community-discover') showCommunity('discover');
  if (action === 'community-create') showCommunity('create');
  if (action === 'community-reels') showCommunity('reels');
  if (action === 'community-profile') showCommunity('profile');
  if (action === 'community-load-more') loadCommunityFeed(false);
  if (action === 'community-load-reels') loadCommunityReels(false);
  if (action === 'community-like') toggleCommunityPost(element.dataset.postId, 'like', true);
  if (action === 'community-unlike') toggleCommunityPost(element.dataset.postId, 'like', false);
  if (action === 'community-save') toggleCommunityPost(element.dataset.postId, 'save', true);
  if (action === 'community-unsave') toggleCommunityPost(element.dataset.postId, 'save', false);
  if (action === 'community-share') shareCommunityPost(element.dataset.postId);
  if (action === 'community-comments') openCommunityComments(element.dataset.postId);
  if (action === 'community-comments-close') {
    state.community.comments.postId = null;
    state.community.comments.items = [];
    state.community.comments.replyTo = null;
    render();
  }
  if (action === 'community-reply-clear') {
    state.community.comments.replyTo = null;
    render();
  }
  if (action === 'community-recipe-open') {
    state.community.recipePostId = element.dataset.postId;
    render();
  }
  if (action === 'community-recipe-close') {
    state.community.recipePostId = null;
    render();
  }
  if (action === 'community-clear-search') {
    state.community.search.q = '';
    state.community.search.type = 'all';
    state.community.search.results = null;
    state.community.search.error = '';
    render();
  }
  if (action === 'community-follow') updateFollow(element.dataset.userId, true);
  if (action === 'community-unfollow') updateFollow(element.dataset.userId, false);
  if (action === 'community-follow-list-close') {
    state.community.followList = null;
    render();
  }
  if (action === 'profile-edit-toggle') {
    state.community.profile.editing = !state.community.profile.editing;
    render();
  }

  return true;
}

function showCommunity(tab = 'feed') {
  state.view = 'community';
  state.community.tab = tab;
  state.authError = '';
  render();

  if (!state.user) return;
  loadCommunityTab(tab);
}

function loadCommunityTab(tab) {
  if (tab === 'feed') {
    if (!state.community.feed.posts.length) loadCommunityFeed(true);
    if (!state.community.discover.data) loadCommunityDiscover();
  }
  if (tab === 'discover' && !state.community.discover.data) loadCommunityDiscover();
  if (tab === 'reels' && !state.community.reels.items.length) loadCommunityReels(true);
  if (tab === 'profile' && !state.community.profile.data) loadCommunityProfile(state.community.profile.userId);
}

async function loadCommunityFeed(reset = false) {
  const feed = state.community.feed;
  if (feed.loading || (!feed.hasMore && !reset)) return;

  feed.loading = true;
  feed.error = '';
  if (reset) {
    feed.posts = [];
    feed.cursor = null;
    feed.hasMore = true;
  }
  render();

  try {
    const cursor = reset || feed.cursor === null ? 0 : feed.cursor;
    const data = await communityRequest(`/api/community/feed?limit=${COMMUNITY_PAGE_SIZE}&cursor=${cursor}`);
    feed.posts = reset ? data.posts : mergePosts(feed.posts, data.posts);
    feed.cursor = data.nextCursor;
    feed.hasMore = data.nextCursor !== null;
  } catch (error) {
    feed.error = error.message;
  } finally {
    feed.loading = false;
    render();
  }
}

async function loadCommunityDiscover() {
  const discover = state.community.discover;
  if (discover.loading) return;

  discover.loading = true;
  discover.error = '';
  render();

  try {
    discover.data = await communityRequest('/api/community/discover');
  } catch (error) {
    discover.error = error.message;
  } finally {
    discover.loading = false;
    render();
  }
}

async function loadCommunityReels(reset = false) {
  const reels = state.community.reels;
  if (reels.loading || (!reels.hasMore && !reset)) return;

  reels.loading = true;
  reels.error = '';
  if (reset) {
    reels.items = [];
    reels.cursor = null;
    reels.hasMore = true;
  }
  render();

  try {
    const cursor = reset || reels.cursor === null ? 0 : reels.cursor;
    const data = await communityRequest(`/api/community/reels?limit=${COMMUNITY_REELS_PAGE_SIZE}&cursor=${cursor}`);
    reels.items = reset ? data.reels : mergePosts(reels.items, data.reels);
    reels.cursor = data.nextCursor;
    reels.hasMore = data.nextCursor !== null;
  } catch (error) {
    reels.error = error.message;
  } finally {
    reels.loading = false;
    render();
  }
}

async function loadCommunityProfile(userId = 'me') {
  const profile = state.community.profile;
  profile.loading = true;
  profile.error = '';
  profile.userId = userId || 'me';
  render();

  try {
    profile.data = await communityRequest(`/api/community/profile/${encodeURIComponent(profile.userId)}`);
  } catch (error) {
    profile.error = error.message;
  } finally {
    profile.loading = false;
    render();
  }
}

function openCommunityProfile(userId) {
  state.community.tab = 'profile';
  state.community.profile.tab = 'posts';
  state.community.profile.editing = false;
  loadCommunityProfile(userId || 'me');
}

async function searchCommunity() {
  const search = state.community.search;
  if (!search.q) {
    search.results = null;
    render();
    return;
  }

  search.loading = true;
  search.error = '';
  render();

  try {
    const params = new URLSearchParams({ q: search.q, type: search.type });
    search.results = await communityRequest(`/api/community/search?${params}`);
  } catch (error) {
    search.error = error.message;
  } finally {
    search.loading = false;
    render();
  }
}

async function submitCommunityPost(formData) {
  const create = state.community.create;
  create.submitting = true;
  create.error = '';
  render();

  try {
    const mediaUrl = String(formData.get('mediaUrl') || '').trim();
    const recipeTitle = String(formData.get('recipeTitle') || '').trim();
    const body = {
      kind: create.kind,
      caption: formData.get('caption'),
      recipeTitle,
      tags: formData.get('tags'),
      media: {
        type: create.kind === 'image' ? 'image' : 'video',
        url: mediaUrl,
        dataUrl: mediaUrl ? '' : create.mediaDataUrl,
        altText: recipeTitle || formData.get('caption')
      },
      recipe: {
        name: recipeTitle,
        ingredients: String(formData.get('ingredients') || '')
          .split(/\r?\n|,/)
          .map((item) => item.trim())
          .filter(Boolean),
        cookingTimeMinutes: Number(formData.get('cookingTimeMinutes')) || 0,
        difficulty: formData.get('difficulty')
      }
    };

    const data = await communityRequest('/api/community/posts', {
      method: 'POST',
      body: JSON.stringify(body)
    });

    create.mediaDataUrl = '';
    create.mediaFileName = '';
    create.kind = 'image';
    state.community.feed.posts = [data.post, ...state.community.feed.posts];
    state.community.tab = 'feed';
    await loadCommunityDiscover();
  } catch (error) {
    create.error = error.message;
  } finally {
    create.submitting = false;
    render();
  }
}

function handleCommunityMediaFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    state.community.create.mediaDataUrl = String(reader.result || '');
    state.community.create.mediaFileName = file.name;
    render();
  };
  reader.onerror = () => {
    state.community.create.error = 'Could not read the selected media file.';
    render();
  };
  reader.readAsDataURL(file);
}

async function toggleCommunityPost(postId, action, enable) {
  try {
    const data = await communityRequest(`/api/community/posts/${encodeURIComponent(postId)}/${action}`, {
      method: enable ? 'POST' : 'DELETE'
    });
    replaceCommunityPost(data.post);
  } catch (error) {
    showCommunityError(error.message);
  }
}

async function shareCommunityPost(postId) {
  try {
    const data = await communityRequest(`/api/community/posts/${encodeURIComponent(postId)}/share`, {
      method: 'POST'
    });
    replaceCommunityPost(data.post);
    const shareUrl = `${window.location.origin}${data.shareUrl || ''}`;
    navigator.clipboard?.writeText(shareUrl).catch(() => {});
  } catch (error) {
    showCommunityError(error.message);
  }
}

async function openCommunityComments(postId) {
  const comments = state.community.comments;
  comments.postId = postId;
  comments.loading = true;
  comments.error = '';
  comments.replyTo = null;
  render();

  try {
    const data = await communityRequest(`/api/community/posts/${encodeURIComponent(postId)}/comments`);
    comments.items = data.comments || [];
  } catch (error) {
    comments.error = error.message;
  } finally {
    comments.loading = false;
    render();
  }
}

async function submitCommunityComment(formData, postId) {
  const comments = state.community.comments;
  comments.loading = true;
  comments.error = '';
  render();

  try {
    const data = await communityRequest(`/api/community/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        text: formData.get('text'),
        parentId: comments.replyTo
      })
    });

    comments.items.push(data.comment);
    comments.replyTo = null;
    replaceCommunityPost(data.post);
  } catch (error) {
    comments.error = error.message;
  } finally {
    comments.loading = false;
    render();
  }
}

async function updateFollow(userId, shouldFollow) {
  try {
    const data = await communityRequest(`/api/community/follow/${encodeURIComponent(userId)}`, {
      method: shouldFollow ? 'POST' : 'DELETE'
    });
    replaceCommunityProfile(data.profile);
    await Promise.all([
      state.community.profile.data ? loadCommunityProfile(state.community.profile.userId) : Promise.resolve(),
      state.community.discover.data ? loadCommunityDiscover() : Promise.resolve()
    ]);
  } catch (error) {
    showCommunityError(error.message);
  }
}

async function loadFollowList(userId, type) {
  state.community.followList = {
    title: type === 'followers' ? 'Followers' : 'Following',
    users: [],
    loading: true,
    error: ''
  };
  render();

  try {
    const data = await communityRequest(`/api/community/${type}/${encodeURIComponent(userId || 'me')}`);
    state.community.followList.users = data.users || [];
  } catch (error) {
    state.community.followList.error = error.message;
  } finally {
    state.community.followList.loading = false;
    render();
  }
}

async function submitCommunityProfile(formData) {
  const profile = state.community.profile;
  profile.loading = true;
  profile.error = '';
  render();

  try {
    await communityRequest('/api/community/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        username: formData.get('username'),
        bio: formData.get('bio'),
        avatarUrl: formData.get('avatarUrl')
      })
    });
    profile.editing = false;
    await loadCommunityProfile('me');
  } catch (error) {
    profile.error = error.message;
  } finally {
    profile.loading = false;
    render();
  }
}

async function communityRequest(path, options = {}) {
  return authRequest(path, {
    ...options,
    headers: {
      ...(options.headers || {})
    }
  });
}

function handleCommunityScroll() {
  if (state.view !== 'community') return;
  const nearBottom = window.innerHeight + window.scrollY > document.body.offsetHeight - 720;
  if (!nearBottom) return;

  if (state.community.tab === 'feed') loadCommunityFeed(false);
  if (state.community.tab === 'reels') loadCommunityReels(false);
}

function mergePosts(existing, incoming = []) {
  const map = new Map(existing.map((post) => [post.id, post]));
  incoming.forEach((post) => map.set(post.id, post));
  return [...map.values()];
}

function replaceCommunityPost(post) {
  if (!post) return;
  const replace = (items) => items.map((item) => item.id === post.id ? post : item);
  state.community.feed.posts = replace(state.community.feed.posts);
  state.community.reels.items = replace(state.community.reels.items);

  const discover = state.community.discover.data;
  if (discover) {
    ['trendingRecipes', 'popularReels', 'recommended'].forEach((key) => {
      discover[key] = replace(discover[key] || []);
    });
  }

  const profile = state.community.profile.data;
  if (profile?.tabs) {
    ['posts', 'reels', 'saved'].forEach((key) => {
      profile.tabs[key] = replace(profile.tabs[key] || []);
    });
  }

  render();
}

function replaceCommunityProfile(profile) {
  if (!profile) return;

  const updatePostAuthor = (post) => post.author?.userId === profile.userId
    ? { ...post, author: profile }
    : post;

  state.community.feed.posts = state.community.feed.posts.map(updatePostAuthor);
  state.community.reels.items = state.community.reels.items.map(updatePostAuthor);

  const discover = state.community.discover.data;
  if (discover) {
    discover.trendingCreators = (discover.trendingCreators || []).map((item) => item.userId === profile.userId ? profile : item);
    ['trendingRecipes', 'popularReels', 'recommended'].forEach((key) => {
      discover[key] = (discover[key] || []).map(updatePostAuthor);
    });
  }
}

function findCommunityPost(postId) {
  if (!postId) return null;

  const pools = [
    state.community.feed.posts,
    state.community.reels.items,
    state.community.discover.data?.trendingRecipes || [],
    state.community.discover.data?.popularReels || [],
    state.community.discover.data?.recommended || [],
    state.community.profile.data?.tabs?.posts || [],
    state.community.profile.data?.tabs?.reels || [],
    state.community.profile.data?.tabs?.saved || []
  ];

  return pools.flat().find((post) => post.id === postId) || null;
}

function showCommunityError(message) {
  state.community.feed.error = message;
  render();
}

function addIngredient(value) {
  const additions = String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
  if (!additions.length) return;
  additions.forEach((clean) => {
    if (!state.ingredients.some((item) => item.toLowerCase() === clean.toLowerCase())) state.ingredients.push(clean);
  });
  state.ingredientDraft = '';
  render();
  document.getElementById('ingredient-input')?.focus({ preventScroll: true });
}

function toggleNavigation(open) {
  state.menuOpen = open;
  document.getElementById('main-nav')?.classList.toggle('is-open', open);
  const button = document.querySelector('.menu-toggle');
  if (button) {
    button.setAttribute('aria-expanded', String(open));
    button.innerHTML = icon(open ? 'x' : 'grid');
  }
}

function preferredScrollBehavior() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
}

async function copyRecipe() {
  if (!state.recipe) return;
  const recipe = state.recipe;
  const text = `${recipe.title}\n${recipe.subtitle || ''}\n\n${recipe.timeMinutes} min · ${recipe.servings} servings\n\nIngredients\n${(recipe.ingredients || []).map((item) => `${item.quantity} ${item.name}`).join('\n')}\n\nMethod\n${(recipe.steps || []).map((step, index) => `${index + 1}. ${step}`).join('\n')}\n\nChef's tip: ${recipe.chefTip || ''}`;
  try {
    await navigator.clipboard.writeText(text);
    state.copyStatus = 'Recipe copied!';
  } catch {
    state.copyStatus = 'Copy unavailable. Please select the recipe text.';
  }
  const button = document.querySelector('[data-action="copy-recipe"]');
  if (button) button.innerHTML = `${icon('copy')} ${state.copyStatus}`;
  const status = document.querySelector('.copy-recipe + [role="status"]');
  if (status) status.textContent = state.copyStatus;
}

function updateServings(delta) {
  state.servings = Math.min(12, Math.max(1, state.servings + delta));
  render();
}

async function generateRecipe() {
  if (state.loading) return;
  if (!state.user) {
    showAuth('login');
    return;
  }

  if (state.cameraCallActive || state.cameraBusy) stopAiVideoCall();
  state.loading = true;
  const controller = new AbortController();
  recipeRequest = controller;
  const started = Date.now();
  let progressMessage = 'Preparing your recipe';
  state.recipeStatus = 'Generating your recipe...';
  state.error = '';
  render();
  recipeProgressTimer = setInterval(() => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    state.recipeStatus = `${progressMessage} · ${seconds}s elapsed`;
    const status = document.getElementById('recipe-progress');
    if (status) status.textContent = state.recipeStatus;
  }, 1000);

  try {
    const data = await generateRecipeThroughJobs({
        ingredients: state.ingredients,
        dish: state.dish,
        language: state.language,
        diet: smartDietForRequest(),
        servings: state.servings,
        skill: 'Beginner'
    }, {
      baseUrl: API_URL, headers: authHeaders(), signal: controller.signal,
      onProgress: ({ reconnecting }) => { progressMessage = reconnecting ? 'Reconnecting while your recipe continues' : 'Preparing your recipe'; }
    });
    if (controller.signal.aborted || recipeRequest !== controller) return;
    state.recipe = data.recipe;
    state.checkedIngredients = [];
    state.completedSteps = [];
    state.copyStatus = '';
    state.currentSessionId = null;

    const cookingResponse = await fetch(`${API_URL}/api/cooking/start`, {
      method: "POST",
      headers: authHeaders(),
      signal: controller.signal,
      body: JSON.stringify({
        recipe: data.recipe
      })
    });

    const cookingData = await readJsonResponse(cookingResponse);
    if (controller.signal.aborted || recipeRequest !== controller) return;

    if (!cookingResponse.ok) {
      throw new Error(cookingData.message || 'Cooking session could not be started.');
    }

    if (!cookingData.sessionId) {
      throw new Error('Cooking session did not return a session ID.');
    }

    state.currentSessionId = cookingData.sessionId;
    state.callReady = false;
    state.videos = data.videos || [];
    state.integrations = data.integrations || null;
    state.warnings = data.warnings || [];
    state.loading = false;
    state.recipeStatus = data.cached ? 'Recipe ready from a validated saved result.' : `Recipe ready in ${((Date.now() - started) / 1000).toFixed(1)}s.`;
    render();
    setTimeout(() => document.getElementById('recipe')?.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' }), 80);
  } catch (error) {
    if (controller.signal.aborted || recipeRequest !== controller) return;
    state.loading = false;
    state.recipeStatus = '';
    state.error = error.name === 'TimeoutError' ? 'The local model is taking too long. Please try again or name a specific dish.' : error.message;
    render();
  } finally {
    if (recipeRequest === controller) {
      clearInterval(recipeProgressTimer); recipeProgressTimer = null; recipeRequest = null;
    }
  }
}

function cancelRecipeGeneration() {
  recipeRequest?.abort(); recipeRequest = null;
  clearInterval(recipeProgressTimer); recipeProgressTimer = null;
  state.loading = false; state.recipeStatus = 'Generation cancelled.';
  render();
}

function showAuth(mode) {
  state.view = 'auth';
  state.authMode = mode;
  state.authError = '';
  render();
  setTimeout(() => document.getElementById('auth-email')?.focus(), 80);
}

function logout() {
  stopAiVideoCall();
  localStorage.removeItem(AUTH_TOKEN_KEY);
  state.user = null;
  state.token = '';
  state.view = 'home';
  state.recipe = null;
  state.videos = [];
  state.currentSessionId = null;
  resetCommunityState();
  render();
}

function resetCommunityState() {
  state.community.feed.posts = [];
  state.community.feed.cursor = null;
  state.community.feed.hasMore = true;
  state.community.feed.error = '';
  state.community.discover.data = null;
  state.community.discover.error = '';
  state.community.reels.items = [];
  state.community.reels.cursor = null;
  state.community.reels.hasMore = true;
  state.community.reels.error = '';
  state.community.profile.userId = 'me';
  state.community.profile.data = null;
  state.community.profile.tab = 'posts';
  state.community.profile.error = '';
  state.community.search.q = '';
  state.community.search.results = null;
  state.community.comments.postId = null;
  state.community.comments.items = [];
  state.community.recipePostId = null;
  state.community.followList = null;
}

async function submitAuth(formData) {
  state.authLoading = true;
  state.authError = '';
  render();

  try {
    const body = {
      email: formData.get('email'),
      password: formData.get('password')
    };
    if (state.authMode === 'register') body.name = formData.get('name');

    const data = await authRequest(`/api/auth/${state.authMode}`, {
      method: 'POST',
      body: JSON.stringify(body)
    });

    saveSession(data);
    state.authLoading = false;
    state.view = 'home';
    render();
  } catch (error) {
    state.authLoading = false;
    state.authError = error.message;
    render();
  }
}

async function restoreSession() {
  if (!state.token) return;

  try {
    const data = await authRequest('/api/auth/me');
    state.user = data.user;
  } catch {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    state.token = '';
    state.user = null;
  }

  render();
}

function saveSession(data) {
  resetCommunityState();
  state.user = data.user;
  state.token = data.token;
  localStorage.setItem(AUTH_TOKEN_KEY, data.token);
}

async function authRequest(path, options = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      ...authHeaders(),
      ...(options.headers || {})
    }
  });
  const data = await readJsonResponse(response);
  if (!response.ok) throw new Error(data.message || 'Authentication failed.');
  return data;
}

function getApiUrl() {
  const configured = window.SWAAD_API_URL;
  if (configured) return configured.replace(/\/$/, '');

  const { protocol, hostname, origin, port } = window.location;
  const servedByStaticDevServer = ['5500', '5501', '3000', '5173'].includes(port);
  if (protocol === 'file:' || servedByStaticDevServer) return 'http://127.0.0.1:8787';
  if (hostname === '127.0.0.1' || hostname === 'localhost') return origin;
  return origin;
}

async function readJsonResponse(response) {
  return readApiResponse(response);
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    ...(state.token ? { Authorization: `Bearer ${state.token}` } : {})
  };
}

function setCameraFullView(expanded) {
  state.cameraFullView = Boolean(expanded);
  applyCameraView();
  const button = document.getElementById('camera-view-toggle');
  if (button) { button.textContent = expanded ? 'Exit full camera view' : 'Full camera view'; button.setAttribute('aria-pressed', String(expanded)); }
  if (expanded) document.getElementById('camera-view-toggle')?.focus();
}
function applyCameraView() {
  const panel = document.getElementById('camera-call');
  panel?.classList.toggle('camera-full-view', state.cameraFullView);
  panel?.setAttribute('role', state.cameraFullView ? 'dialog' : 'region');
  if (state.cameraFullView) panel?.setAttribute('aria-modal', 'true');
  else panel?.removeAttribute('aria-modal');
  document.body?.classList.toggle('camera-view-open', state.cameraFullView);
}

function renderKitchenDetections() {
  const status = document.getElementById('detection-status');
  if (status) status.textContent = state.detectionStatus;
  const result = state.detectionResult;
  const snapshot = document.getElementById('detection-snapshot');
  if (snapshot) snapshot.hidden = !result || !state.detectionFrame;
  const inventory = document.getElementById('detection-inventory');
  if (inventory) inventory.textContent = result ? (result.items || []).map((item) => `Possible ${item.label} × ${item.visible_count}`).join(' · ') || 'No clear matches. Move closer and improve the lighting.' : '';
  const image = document.getElementById('detection-image');
  if (image && state.detectionFrame && image.getAttribute('src') !== state.detectionFrame) image.src = state.detectionFrame;
  const overlay = document.getElementById('detection-overlay');
  if (!overlay || !result) { if (overlay) overlay.innerHTML = ''; return; }
  overlay.setAttribute('viewBox', `0 0 ${result.width} ${result.height}`);
  overlay.innerHTML = (result.detections || []).slice(0, 30).map((item) => {
    const [x1, y1, x2, y2] = item.box_xyxy || [];
    if (![x1, y1, x2, y2].every(Number.isFinite)) return '';
    const label = `Possible ${item.label}${item.alternatives?.length ? ` / ${item.alternatives.join(' / ')}` : ''}`;
    return `<g><rect x="${x1}" y="${y1}" width="${Math.max(0, x2-x1)}" height="${Math.max(0, y2-y1)}"/><text x="${x1+3}" y="${Math.max(20, y1-5)}">${escapeHtml(label)}</text></g>`;
  }).join('');
}
function acceptKitchenDetections(result, frame) {
  if (!result?.detections) { state.detectionStatus = result?.message || 'Ingredient detector unavailable. The assistant can still inspect the camera image.'; state.detectionResult = null; renderKitchenDetections(); return; }
  state.detectionResult = result; state.detectionFrame = frame;
  state.detectionStatus = `Analyzed snapshot · ${((result.inferenceMs || 0)/1000).toFixed(1)} s · labels are suggestions, not confirmed ingredients`;
  renderKitchenDetections();
}
function stopKitchenDetection() {
  detectionGeneration++;
  clearTimeout(detectionTimer); detectionTimer = null;
  detectionRequest?.abort(); detectionRequest = null;
  state.detectionResult = null; state.detectionFrame = '';
  state.detectionStatus = state.cameraCallActive ? 'Automatic detection paused.' : 'Ingredient detection starts with the call.';
  renderKitchenDetections();
}
function scheduleKitchenDetection(delay = 8000) {
  clearTimeout(detectionTimer);
  if (state.cameraCallActive && state.autoDetect) detectionTimer = setTimeout(scanKitchenFrame, delay);
}
function scanReplySnapshot(frame, turn) {
  const controller = new AbortController(); detectionRequest = controller;
  // This subscriber may finish after speech. It shares the same server frame
  // inference with the short-lived evidence subscriber used by the reply.
  fetch(`${API_URL}/api/cooking/detect`, { method: 'POST', headers: authHeaders(), signal: controller.signal,
    body: JSON.stringify({ sessionId: state.currentSessionId, imageData: frame })
  }).then(async (response) => {
    const data = await readJsonResponse(response);
    if (!response.ok) throw new Error(data.message || 'Detailed detection is not ready.');
    if (turn === cameraTurn && !controller.signal.aborted) acceptKitchenDetections(data, frame);
  }).catch((error) => {
    if (turn !== cameraTurn || controller.signal.aborted) return;
    state.detectionStatus = error.message; renderKitchenDetections();
  }).finally(() => {
    if (detectionRequest === controller) detectionRequest = null;
    if (turn === cameraTurn) scheduleKitchenDetection();
  });
}
async function scanKitchenFrame() {
  if (!state.cameraCallActive || !state.autoDetect) return;
  if (state.cameraBusy || detectionRequest) { scheduleKitchenDetection(); return; }
  const frame = captureCameraFrame(1280);
  if (!frame) { scheduleKitchenDetection(1000); return; }
  const generation = detectionGeneration;
  const controller = new AbortController(); detectionRequest = controller;
  state.detectionStatus = 'Scanning a camera snapshot…'; renderKitchenDetections();
  try {
    const response = await fetch(`${API_URL}/api/cooking/detect`, { method: 'POST', headers: authHeaders(), signal: controller.signal,
      body: JSON.stringify({ sessionId: state.currentSessionId, imageData: frame }) });
    const data = await readJsonResponse(response);
    if (generation !== detectionGeneration || !state.cameraCallActive) return;
    if (!response.ok) throw new Error(data.message || 'Detection is not ready yet.');
    acceptKitchenDetections(data, frame);
  } catch (error) {
    if (controller.signal.aborted || generation !== detectionGeneration) return;
    state.detectionStatus = error.message; renderKitchenDetections();
  } finally {
    if (detectionRequest === controller) detectionRequest = null;
    if (generation === detectionGeneration) scheduleKitchenDetection();
  }
}

function updateCallUI() {
  const toggle = document.getElementById('call-toggle');
  if (toggle) {
    toggle.dataset.action = state.callStarting || state.cameraCallActive ? 'stop-camera' : 'start-camera';
    toggle.textContent = state.callStarting ? 'Cancel call setup' : state.cameraCallActive ? 'End call' : 'Start AI video call';
  }
  const status = document.getElementById('camera-status');
  if (status) {
    status.textContent = state.cameraStatus || (state.callPreparing ? 'Warming up your cooking companion...' : state.callReady ? 'Companion ready' : 'Start a call or type a question');
    status.classList.toggle('listening', state.cameraListening);
  }
  for (const [id, value] of [['camera-transcript', state.cameraTranscript ? `You: ${state.cameraTranscript}` : ''], ['camera-reply', state.cameraReply], ['camera-error', state.cameraError], ['camera-latency', state.cameraLatency]]) {
    const element = document.getElementById(id); if (element) element.textContent = value;
  }
  const voice = document.getElementById('voice-status'); if (voice) voice.textContent = state.voiceStatus;
  const confirmation = document.getElementById('transcript-confirmation'); if (confirmation) confirmation.hidden = !state.pendingTranscript;
  document.querySelectorAll('[data-action="inspect-camera"], [data-action="interrupt-call"]').forEach((button) => { button.disabled = !state.cameraCallActive; });
}

function prepareCookingCompanion() {
  if (prepareCallPromise) return prepareCallPromise;
  state.callPreparing = true;
  updateCallUI();
  prepareCallPromise = (async () => {
    const response = await fetch(`${API_URL}/api/cooking/prepare`, { method: 'POST', headers: authHeaders() });
    const data = await readJsonResponse(response);
    if (!response.ok) throw new Error(response.status === 404 ? 'Restart the web server to enable the updated cooking companion, then refresh this page.' : data.message || 'Could not prepare the cooking companion.');
    state.callReady = true;
    return data;
  })().finally(() => { state.callPreparing = false; prepareCallPromise = null; updateCallUI(); });
  return prepareCallPromise;
}

async function startAiVideoCall() {
  if (!state.currentSessionId) return;
  window.speechSynthesis?.getVoices?.();
  if (!navigator.mediaDevices?.getUserMedia) {
    state.cameraError = 'Camera access is unavailable here. You can still type questions below.'; updateCallUI(); return;
  }
  cancelCallTurn();
  const turn = cameraTurn;
  state.callStarting = true;
  state.cameraError = ''; state.cameraStatus = 'Preparing your call...'; updateCallUI();
  try {
    await prepareCookingCompanion();
    if (turn !== cameraTurn) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 24 } },
      audio: false
    });
    if (turn !== cameraTurn) { stream.getTracks().forEach((track) => track.stop()); return; }
    stopCameraStream();
    state.cameraStream = stream;
    state.callStarting = false;
    state.cameraActive = true; state.cameraCallActive = true; state.cameraBusy = false;
    state.cameraTranscript = ''; state.cameraReply = ''; state.cameraStatus = 'Call ready';
    state.pendingTranscript = ''; state.cameraFullView = state.cameraOpenFull;
    render();
    scheduleKitchenDetection(1500);
    speakText(friendlyCallGreeting(), { onEnd: () => listenDuringCall() });
  } catch (error) {
    if (turn !== cameraTurn) return;
    state.callStarting = false;
    state.cameraStatus = '';
    state.cameraError = /NotAllowed|Permission/.test(error.name) ? 'Camera or microphone access was declined. You can type a question instead.' : error.message;
    updateCallUI();
  }
}

function cancelCallTurn() {
  state.callStarting = false;
  state.pendingTranscript = '';
  cameraTurn++;
  cameraRequest?.abort(); cameraRequest = null;
  clearTimeout(cameraRestartTimer); clearTimeout(cameraSpeechTimer);
  stopActiveRecognition();
  cameraSpeechTask?.cancel(); cameraSpeechTask = null;
  window.speechSynthesis?.cancel();
  state.cameraBusy = false; state.cameraListening = false;
}
function stopAiVideoCall() {
  state.cameraCallActive = false;
  cancelCallTurn();
  stopKitchenDetection(); setCameraFullView(false);
  stopCameraStream(); state.cameraActive = false; state.cameraStatus = 'Call ended';
  render();
}
function stopCameraStream() {
  state.cameraStream?.getTracks().forEach((track) => track.stop()); state.cameraStream = null;
}
function attachCameraStream() {
  const video = document.getElementById('camera-preview');
  if (!video || !state.cameraStream || video.srcObject === state.cameraStream) return;
  video.srcObject = state.cameraStream;
}
function listenDuringCall() {
  if (!state.cameraCallActive || state.cameraBusy || activeRecognition || state.pendingTranscript) return;
  if (window.speechSynthesis?.speaking) { scheduleCallListen(350); return; }
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    state.cameraStatus = 'Type a question below';
    state.cameraError = 'Voice recognition is not available in this browser. Typed questions and Inspect camera still work.';
    updateCallUI(); return;
  }
  const recognition = new SpeechRecognition();
  activeRecognition = recognition;
  recognition.lang = speechLanguageFor(state.language);
  recognition.continuous = false; recognition.interimResults = true; recognition.maxAlternatives = 3;
  let transcript = '', finalTranscript = '', confidence = 1, allFinal = false, errored = false, submitted = false;
  const finish = () => {
    if (submitted || errored || activeRecognition !== recognition || !state.cameraCallActive) return;
    submitted = true;
    const text = transcript.trim();
    activeRecognition = null;
    clearTimeout(cameraSpeechTimer);
    try { recognition.stop(); } catch {}
    state.cameraListening = false;
    if (text && (!allFinal || confidence < 0.6)) {
      state.pendingTranscript = text;
      state.voiceStatus = 'Please check what I heard before I answer.';
      const input = document.getElementById('call-question'); if (input) input.value = text;
      updateCallUI();
    } else if (finalTranscript) { state.voiceStatus = ''; processCameraMessage(finalTranscript, 'user'); }
    else scheduleCallListen(350);
  };
  recognition.onresult = (event) => {
    if (submitted || activeRecognition !== recognition || !state.cameraCallActive) return;
    const results = Array.from(event.results || []);
    transcript = results.map((result) => result?.[0]?.transcript || '').join(' ').trim();
    finalTranscript = results.filter((result) => result.isFinal).map((result) => result?.[0]?.transcript || '').join(' ').trim();
    const scores = results.filter((result) => result.isFinal && result[0]?.confidence > 0).map((result) => result[0].confidence);
    confidence = scores.length ? Math.min(...scores) : 1;
    allFinal = Boolean(results.length) && results.every((result) => result.isFinal);
    state.cameraTranscript = transcript; updateCallUI();
    clearTimeout(cameraSpeechTimer);
    if (allFinal) finish();
  };
  // Ask the recognizer to finalize instead of submitting an interim guess.
  recognition.onspeechend = () => { cameraSpeechTimer = setTimeout(() => { try { recognition.stop(); } catch {} }, 800); };
  recognition.onerror = (event) => {
    if (submitted || activeRecognition !== recognition) return;
    errored = true; activeRecognition = null; state.cameraListening = false;
    clearTimeout(cameraSpeechTimer);
    if (event.error === 'no-speech') { scheduleCallListen(250); return; }
    state.cameraError = 'Voice recognition stopped. Use Ask another question or type below.';
    updateCallUI();
  };
  recognition.onend = finish;
  try {
    state.cameraListening = true; state.cameraStatus = 'Listening...'; updateCallUI(); recognition.start();
  } catch {
    activeRecognition = null; state.cameraListening = false;
    state.cameraError = 'Voice recognition could not start. You can type a question instead.'; updateCallUI();
  }
}

function createCallSpeech(turn) {
  let pending = 0, ended = false, cancelled = false, resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const complete = () => { if (ended && !pending) resolveDone(); };
  const sentences = createSentenceBuffer((sentence) => {
    if (cancelled || turn !== cameraTurn || !state.cameraCallActive || !window.speechSynthesis) return;
    const utterance = new SpeechSynthesisUtterance(sentence.replace(/[*#`]/g, ''));
    if (!configureSpeechVoice(utterance)) return;
    pending++;
    let finished = false;
    const end = () => { if (finished || cancelled) return; finished = true; pending--; complete(); };
    utterance.onend = end; utterance.onerror = end;
    window.speechSynthesis.speak(utterance);
  });
  const task = { push: (text) => { if (!cancelled) sentences.push(text); }, finish: () => { if (!cancelled) sentences.finish(); ended = true; complete(); return done; }, cancel: () => { cancelled = true; resolveDone(); } };
  cameraSpeechTask = task;
  return task;
}

async function processCameraMessage(message, mode = 'user') {
  if (!state.currentSessionId) return;
  // Spoken questions supersede pending work; ending the call invalidates all callbacks.
  cancelCallTurn();
  stopKitchenDetection();
  state.pendingTranscript = ''; state.voiceStatus = '';
  const turn = cameraTurn;
  const controller = new AbortController(); cameraRequest = controller;
  const visual = mode === 'inspect' || (state.cameraCallActive && needsVisualContext(message));
  const imageData = visual ? captureCameraFrame(1280) : '';
  if (visual && !imageData) { state.cameraError = 'The camera is not ready. Show the item clearly and try again.'; updateCallUI(); scheduleCallListen(300); return; }
  state.cameraBusy = true; state.cameraListening = false; state.cameraTranscript = message;
  state.cameraReply = ''; state.cameraError = ''; state.cameraLatency = '';
  state.cameraStatus = imageData ? 'Inspecting the current camera frame...' : 'Thinking about your question...'; updateCallUI();
  if (imageData) scanReplySnapshot(imageData, turn);
  const started = performance.now(); let firstToken = false;
  const speech = createCallSpeech(turn);
  try {
    const response = await fetch(`${API_URL}/api/cooking/message`, {
      method: 'POST', headers: authHeaders(), signal: controller.signal,
      body: JSON.stringify({ sessionId: state.currentSessionId, message, ...(imageData ? { imageData } : {}), language: state.language, mode: mode === 'inspect' ? 'user' : mode, stream: true })
    });
    if (!response.ok) { const data = await readJsonResponse(response); throw new Error(data.message || 'The cooking guide could not respond.'); }
    if (!response.headers.get('content-type')?.includes('application/x-ndjson')) throw new Error('Restart the web server to enable streamed replies, then refresh this page.');
    const result = await readCallStream(response, (text) => {
      if (turn !== cameraTurn) return;
      if (!firstToken) { firstToken = true; state.cameraLatency = `First response in ${((performance.now() - started) / 1000).toFixed(1)} s ? ${imageData ? 'fresh camera frame' : 'recipe conversation'}`; }
      state.cameraReply += text; state.cameraStatus = 'Chef is responding...'; updateCallUI(); speech.push(text);
    }, (vision) => { if (turn === cameraTurn) acceptKitchenDetections(vision, imageData); });
    if (turn !== cameraTurn) return;
    if (!state.cameraReply) {
      const text = result.aiReply || result.instruction || result.message || '';
      state.cameraReply = text; speech.push(text);
    }
    if (Number.isInteger(result.currentStep) && result.currentStep >= 0) {
      state.completedSteps = Array.from({ length: result.finished ? state.recipe.steps.length : result.currentStep }, (_, index) => index);
    }
    state.cameraStatus = 'Finishing reply...'; updateCallUI();
    await speech.finish();
    if (turn !== cameraTurn) return;
    state.cameraBusy = false; state.cameraStatus = state.cameraCallActive ? 'Ready for your next question' : 'Reply complete'; updateCallUI();
    scheduleCallListen(350);
  } catch (error) {
    if (turn !== cameraTurn || controller.signal.aborted) return;
    window.speechSynthesis?.cancel();
    speech.cancel();
    state.cameraBusy = false; state.cameraError = error.message || 'Please try your question again.';
    state.cameraStatus = 'Ready to retry'; updateCallUI(); scheduleCallListen(400);
  } finally { if (cameraRequest === controller) cameraRequest = null; if (cameraSpeechTask === speech) cameraSpeechTask = null; if (turn === cameraTurn) scheduleKitchenDetection(); }
}
function scheduleCallListen(delay = 150) {
  clearTimeout(cameraRestartTimer);
  if (state.cameraCallActive) cameraRestartTimer = setTimeout(listenDuringCall, delay);
}
function stopActiveRecognition() {
  const recognition = activeRecognition; activeRecognition = null;
  clearTimeout(cameraSpeechTimer);
  try { recognition?.abort(); } catch {}
}

function smartDietForRequest() { return state.diet; }

function friendlyCallGreeting() {
  return {
    en: "I'm here with you. What are you cooking? Ask me a question, or tap Inspect camera and show me one ingredient.",
    hi: 'मैं आपके साथ हूँ। आप क्या बना रहे हैं? सवाल पूछिए या कैमरे में एक सामग्री दिखाइए।',
    mr: 'मी तुमच्यासोबत आहे. तुम्ही काय बनवत आहात? प्रश्न विचारा किंवा कॅमेऱ्यात एक साहित्य दाखवा.',
    ta: 'நான் உதவத் தயாராக இருக்கிறேன். நீங்கள் என்ன சமைக்கிறீர்கள்? கேள்வி கேளுங்கள் அல்லது ஒரு பொருளைக் கேமராவில் காட்டுங்கள்.',
    te: 'నేను మీకు సహాయం చేయడానికి సిద్ధంగా ఉన్నాను. మీరు ఏమి వండుతున్నారు? ప్రశ్న అడగండి లేదా ఒక పదార్థాన్ని కెమెరాకు చూపించండి.',
    bn: 'আমি আপনার পাশে আছি। আপনি কী রান্না করছেন? প্রশ্ন করুন অথবা ক্যামেরায় একটি উপকরণ দেখান।',
    gu: 'હું તમારી સાથે છું. તમે શું બનાવી રહ્યા છો? પ્રશ્ન પૂછો અથવા કેમેરામાં એક સામગ્રી બતાવો.',
    kn: 'ನಾನು ನಿಮಗೆ ಸಹಾಯ ಮಾಡಲು ಸಿದ್ಧವಾಗಿದ್ದೇನೆ. ನೀವು ಏನು ಅಡುಗೆ ಮಾಡುತ್ತಿದ್ದೀರಿ? ಪ್ರಶ್ನೆ ಕೇಳಿ ಅಥವಾ ಒಂದು ಪದಾರ್ಥವನ್ನು ಕ್ಯಾಮೆರಾಗೆ ತೋರಿಸಿ.',
    ml: 'ഞാൻ സഹായിക്കാൻ തയ്യാറാണ്. നിങ്ങൾ എന്താണ് പാചകം ചെയ്യുന്നത്? ചോദ്യം ചോദിക്കൂ അല്ലെങ്കിൽ ഒരു ചേരുവ ക്യാമറയിൽ കാണിക്കൂ.',
    pa: 'ਮੈਂ ਤੁਹਾਡੇ ਨਾਲ ਹਾਂ। ਤੁਸੀਂ ਕੀ ਬਣਾ ਰਹੇ ਹੋ? ਸਵਾਲ ਪੁੱਛੋ ਜਾਂ ਕੈਮਰੇ ਵਿੱਚ ਇੱਕ ਸਮੱਗਰੀ ਦਿਖਾਓ।'
  }[state.language] || "I'm here. Ask me a cooking question, or show me an ingredient.";
}
function captureCameraFrame(maxWidth = 960) {
  const video = document.getElementById('camera-preview');
  if (!video?.videoWidth || !video?.videoHeight) return '';
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, maxWidth / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.88);
}

function speechLanguageFor(language) {
  return {
    en: 'en-IN',
    hi: 'hi-IN',
    mr: 'mr-IN',
    ta: 'ta-IN',
    te: 'te-IN',
    bn: 'bn-IN',
    gu: 'gu-IN',
    kn: 'kn-IN',
    ml: 'ml-IN',
    pa: 'pa-IN'
  }[language] || 'en-IN';
}

function speakText(text, options = {}) {
  if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') { options.onEnd?.(); return; }
  speechSynthesis.cancel();
  const utterance =
    new SpeechSynthesisUtterance(
      text
    );

  if (!configureSpeechVoice(utterance)) { options.onEnd?.(); updateCallUI(); return; }
  utterance.onend = () => options.onEnd?.();
  utterance.onerror = () => options.onEnd?.();

  speechSynthesis.speak(
    utterance
  );
}

function configureSpeechVoice(utterance) {
  const language = speechLanguageFor(state.language);
  const voices = window.speechSynthesis?.getVoices?.() || [];
  const matching = voices.filter((voice) => voice.lang?.toLowerCase().split('-')[0] === language.toLowerCase().split('-')[0]);
  const selected = matching.find((voice) => voice.lang.toLowerCase() === language.toLowerCase() && voice.localService)
    || matching.find((voice) => voice.lang.toLowerCase() === language.toLowerCase()) || matching.find((voice) => voice.localService) || matching[0];
  if (voices.length && !selected) { state.voiceStatus = 'No installed voice matches this language. Replies remain visible; install a matching system voice to hear them.'; updateCallUI(); return false; }
  if (selected) utterance.voice = selected;
  utterance.lang = language; utterance.rate = 0.98; utterance.pitch = 1;
  return true;
}

function formatCount(value) {
  const number = Number(value) || 0;
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (number >= 1_000) return `${(number / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(number);
}

function formatTimeAgo(value) {
  const timestamp = new Date(value).getTime();
  if (!timestamp) return 'just now';

  const seconds = Math.max(1, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(value).toLocaleDateString();
}

function icon(name) {
  const icons = {
    check: '<svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/></svg>',
    home: '<svg viewBox="0 0 24 24"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M9 20v-6h6v6"/></svg>',
    utensils: '<svg viewBox="0 0 24 24"><path d="M7 2v8M4 2v8M10 2v8M4 10c0 2 1.5 3.5 3 3.5S10 12 10 10M7 13.5V22M17 2c2 2 3 4.5 3 7.5 0 3.5-1.3 5.5-3 5.5h-1v7"/></svg>',
    sparkles: '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3zM5 16l.8 2.2L8 19l-2.2.8L5 22l-.8-2.2L2 19l2.2-.8L5 16zM19 2l.8 2.2L22 5l-2.2.8L19 8l-.8-2.2L16 5l2.2-.8L19 2z"/></svg>',
    globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14 0 18M12 3c-3 3.5-3 14 0 18"/></svg>',
    video: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="14" height="12" rx="2"/><path d="M17 10l4-2v8l-4-2z"/></svg>',
    image: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><circle cx="8.5" cy="10.5" r="1.5"/><path d="M21 16l-5-5L5 21"/></svg>',
    clapper: '<svg viewBox="0 0 24 24"><path d="M4 11h16v9H4z"/><path d="M4 11l3-7 16 3-3 7"/><path d="M9 5l-3 7M15 6l-3 7"/></svg>',
    compass: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/></svg>',
    heart: '<svg viewBox="0 0 24 24"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 1 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>',
    message: '<svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3 1.3-5A8 8 0 1 1 21 12z"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/></svg>',
    plusSquare: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8v8M8 12h8"/></svg>',
    user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
    grid: '<svg viewBox="0 0 24 24"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg>',
    save: '<svg viewBox="0 0 24 24"><path d="M5 3h14v18H5z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/></svg>',
    phone: '<svg viewBox="0 0 24 24"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.4 19.4 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.8.6 2.6a2 2 0 0 1-.5 2.1L8 9.6a16 16 0 0 0 6.4 6.4l1.2-1.2a2 2 0 0 1 2.1-.5c.8.3 1.7.5 2.6.6a2 2 0 0 1 1.7 2z"/></svg>',
    phoneOff: '<svg viewBox="0 0 24 24"><path d="M10.7 5.3 9.2 3.8A2 2 0 0 0 7.8 3H4.1a2 2 0 0 0-2 2.2 19.8 19.8 0 0 0 3.1 8.6 19.4 19.4 0 0 0 6 6 19.8 19.8 0 0 0 8.6 3.1 2 2 0 0 0 2.2-2v-3.7a2 2 0 0 0-.8-1.6l-1.5-1.1a2 2 0 0 0-2.1-.2l-2 1a16 16 0 0 1-6.9-6.9l1-2a2 2 0 0 0-.4-2.1z"/><path d="M2 2l20 20"/></svg>',
    chef: '<svg viewBox="0 0 24 24"><path d="M7 11a4 4 0 1 1 2-7 5 5 0 0 1 6 0 4 4 0 1 1 2 7v8H7z"/><path d="M7 15h10"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><path d="M14.5 4l1.5 3H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h4l1.5-3z"/><circle cx="12" cy="14" r="4"/></svg>',
    mic: '<svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg>',
    flame: '<svg viewBox="0 0 24 24"><path d="M12 22c-4 0-7-3-7-7 0-3 2-5 4-7 1 3 3 4 5 1 2 2 5 5 5 8 0 3-3 5-7 5z"/></svg>',
    leaf: '<svg viewBox="0 0 24 24"><path d="M20 4c-8 0-14 4-14 10a6 6 0 0 0 6 6c6 0 8-8 8-16z"/><path d="M6 18c3-4 7-6 12-8"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    users: '<svg viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-8 0v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.8M17 3.2a4 4 0 0 1 0 7.6"/></svg>',
    external: '<svg viewBox="0 0 24 24"><path d="M14 3h7v7M10 14L21 3M21 14v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h6"/></svg>'
  };
  return icons[name] || '';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }[char]));
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#096;');
}

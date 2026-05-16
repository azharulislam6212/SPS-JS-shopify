
 class MirageSPA {
  constructor(options = {}) {
    this.cache = new Map();
    this.controller = null;

    this.options = Object.assign(
      {
        maxCacheEntries: 25,
        mainSelector: '#MainContent',
        spaLinkAttribute: 'data-spa-link',
        bodyClassPrefix: 'template-', // customize if you want
        enablePrefetchOnHover: true,
        enableViewTransitions: true
      },
      options
    );

    if (!this.supportsSPA()) return;

    this.init();
  }

  /* --------------------------------------------------
   ENV / SUPPORT CHECK
  -------------------------------------------------- */

  supportsSPA() {
    if (window.Shopify && Shopify.designMode) return false;
    if (!('fetch' in window) || !('URL' in window) || !('history' in window)) return false;
    return true;
  }

  /* --------------------------------------------------
   INIT
  -------------------------------------------------- */

  init() {
    this.bindLinks();

    if (this.options.enablePrefetchOnHover) {
      this.prefetchOnHover();
    }

    window.addEventListener('popstate', () => {
      this.navigate(location.href, false);
    });
  }

  /* --------------------------------------------------
   LINK HANDLER (OPT-IN VIA data-spa-link)
  -------------------------------------------------- */

  bindLinks() {
    document.addEventListener('click', (event) => {
      const link = event.target.closest('a');
      if (!link) return;

      if (this.shouldIgnore(link)) return;

      event.preventDefault();
      this.navigate(link.href);
    });
  }

  shouldIgnore(link) {
    if (link.target === '_blank') return true;

    const url = new URL(link.href, location.origin);

    if (url.origin !== location.origin) return true;
    if (link.hasAttribute('download')) return true;
    if (url.hash && url.pathname === location.pathname && url.search === location.search) return true;
    if (url.protocol === 'mailto:' || url.protocol === 'tel:') return true;

    // REQUIRE OPT-IN ATTRIBUTE
    if (!link.hasAttribute(this.options.spaLinkAttribute)) return true;

    // SENSITIVE ROUTES → ALWAYS FULL LOAD
    const sensitivePrefixes = ['/checkout', '/cart', '/account', '/orders', '/apps', '/tools'];
    if (sensitivePrefixes.some((p) => url.pathname.startsWith(p))) return true;

    if (link.closest('[data-no-spa]')) return true;
    if (link.closest('cart-drawer')) return true;
    if (link.closest('form[action*="/cart/add"]')) return true;

    return false;
  }

  /* --------------------------------------------------
   PREFETCH
  -------------------------------------------------- */

  prefetchOnHover() {
    document.addEventListener('mouseover', (event) => {
      const link = event.target.closest('a');
      if (!link) return;
      if (this.shouldIgnore(link)) return;
      this.prefetch(link.href);
    });
  }

  async prefetch(url) {
    const normalized = new URL(url, location.origin).href;
    if (this.cache.has(normalized)) return;

    try {
      const html = await fetch(normalized, { credentials: 'same-origin' }).then((r) => r.text());
      this.cache.set(normalized, html);

      if (this.cache.size > this.options.maxCacheEntries) {
        const first = this.cache.keys().next().value;
        this.cache.delete(first);
      }
    } catch (_) {}
  }

  /* --------------------------------------------------
   NAVIGATION CORE
  -------------------------------------------------- */

  async navigate(url, push = true) {
    const normalizedCurrent = new URL(location.href, location.origin).href;
    const normalizedTarget = new URL(url, location.origin).href;

    if (normalizedCurrent === normalizedTarget) {
      window.location.reload();
      return;
    }

    const route = this.getRoute(normalizedTarget);

    // safeguard: if target is sensitive (e.g. from manual call), fallback
    if (this.isSensitivePath(route.path)) {
      window.location.href = normalizedTarget;
      return;
    }

    document.documentElement.classList.add('is-loading');

    if (this.controller) this.controller.abort();
    this.controller = new AbortController();

    try {
      let html;

      if (this.cache.has(normalizedTarget)) {
        html = this.cache.get(normalizedTarget);
      } else {
        html = await fetch(normalizedTarget, {
          signal: this.controller.signal,
          credentials: 'same-origin'
        }).then((r) => {
          if (!r.ok || r.status >= 300) {
            throw new Error('Non-OK response');
          }
          return r.text();
        });
      }

      const doc = new DOMParser().parseFromString(html, 'text/html');

      const newContent = doc.querySelector(this.options.mainSelector);
      const currentContent = document.querySelector(this.options.mainSelector);

      if (!newContent || !currentContent) {
        window.location.href = normalizedTarget;
        return;
      }

      newContent.querySelectorAll('img').forEach((img) => {
        img.loading = 'lazy';
        img.decoding = 'async';
      });

      await new Promise((r) => requestAnimationFrame(r));

      const swap = () => {
        currentContent.innerHTML = newContent.innerHTML;
        this.syncBodyClasses(doc.body);
        document.title = doc.title;
        this.syncSEO(doc);
        this.syncMarketing();
        this.reinitialize();
      };

      if (this.options.enableViewTransitions && document.startViewTransition) {
        await document.startViewTransition(swap).finished;
      } else {
        swap();
      }

      if (push) {
        history.pushState({}, '', normalizedTarget);
      }

      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch (err) {
      console.error('[MirageSPA] navigation error, falling back to full load:', err);
      window.location.href = url;
    } finally {
      requestAnimationFrame(() => {
        document.documentElement.classList.remove('is-loading');
      });
    }
  }

  getRoute(url) {
    const u = new URL(url, location.origin);
    return {
      url: u.href,
      path: u.pathname,
      search: u.search
    };
  }

  isSensitivePath(pathname) {
    const sensitivePrefixes = ['/checkout', '/cart', '/account', '/orders', '/apps', '/tools'];
    return sensitivePrefixes.some((p) => pathname.startsWith(p));
  }

  /* --------------------------------------------------
   SEO SYNC
  -------------------------------------------------- */

  syncSEO(doc) {
    const newCanonical = doc.querySelector('link[rel="canonical"]');
    const oldCanonical = document.querySelector('link[rel="canonical"]');

    if (newCanonical && oldCanonical) {
      oldCanonical.href = newCanonical.href;
    }

    const newDesc = doc.querySelector('meta[name="description"]');
    const oldDesc = document.querySelector('meta[name="description"]');

    if (newDesc && oldDesc) {
      oldDesc.content = newDesc.content;
    }
  }

  /* --------------------------------------------------
   MARKETING SYNC
  -------------------------------------------------- */

  syncMarketing() {
    window.dataLayer = window.dataLayer || [];

    window.dataLayer.push({
      event: 'page_view',
      page_location: location.href,
      page_title: document.title
    });

    window.ShopifyAnalytics?.reportPageView?.();
    window.fbq?.('track', 'PageView');
    window.ttq?.track?.('ViewContent');
  }

  /* --------------------------------------------------
   BODY CLASS SYNC (SAFE)
  -------------------------------------------------- */

  syncBodyClasses(newBody) {
    const prefix = this.options.bodyClassPrefix;

    const old = document.body;
    const oldClasses = Array.from(old.classList);
    const newClasses = Array.from(newBody.classList);

    const filteredOld = oldClasses.filter((c) => !c.startsWith(prefix));
    const newPageClasses = newClasses.filter((c) => c.startsWith(prefix));

    old.className = [...filteredOld, ...newPageClasses].join(' ');
  }

  /* --------------------------------------------------
   SHOPIFY / THEME REINIT
  -------------------------------------------------- */

  reinitialize() {
    const sections = document.querySelectorAll('[data-section-id]');

    sections.forEach((section) => {
      if (section.dataset.initialized) {
        delete section.dataset.initialized;
      }

      section.dispatchEvent(
        new CustomEvent('shopify:section:load', {
          bubbles: true,
          detail: {
            sectionId: section.dataset.sectionId,
            sectionContainer: section
          }
        })
      );
    });

    document.dispatchEvent(new Event('theme:loaded'));
    document.dispatchEvent(new Event('page:transition:end'));
  }
}

/* --------------------------------------------------
 INIT
-------------------------------------------------- */

if (!(window.Shopify && Shopify.designMode)) {
  window.mirageSPA = new MirageSPA();
}

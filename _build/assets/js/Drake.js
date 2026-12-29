import emitter from './EE';
import { Draggable, Sortable } from '@shopify/draggable';
import Element from './Content/Element';
import fredConfig from "./Config";
import { buildBlueprint } from "./Utils";
import { loadBlueprint } from './Actions/blueprints';

const DROPZONE_SELECTOR = '[data-fred-dropzone]:not([data-fred-dropzone=""])';

class Drake {
    constructor() {
        this.drake = null;

        this.topScroll = null;
        this.bottomScroll = null;
        this.scrollSpeed = null;
        this.lastPosition = null;

        this.scrollHandler = this.scrollHandler.bind(this);
    }

    /**
     * Sidebar sources (elements & blueprints) plus every named dropzone on the page, nested ones included.
     */
    getContainers() {
        const containers = new Set(document.querySelectorAll('.source'));
        document.querySelectorAll(DROPZONE_SELECTOR).forEach(container => containers.add(container));

        return [...containers];
    }

    initDrake() {
        this.drake = new Sortable(this.getContainers(), {
            draggable: '.fred--draggable',
            // Page blocks can only be dragged by their handle, sidebar thumbs from anywhere
            handle: '.handle, .source .fred--draggable',
            // Require some movement before a drag starts, so clicks on toolbar buttons still work
            distance: 5,
            mirror: {
                appendTo: 'body',
                constrainDimensions: false,
            },
            classes: {
                'mirror': 'fred--drag-mirror',
                'source:dragging': 'fred--drag-placeholder',
                'body:dragging': 'fred--dragging',
            },
            // Fred has its own window auto-scroll (see registerScroller)
            exclude: {
                plugins: [Draggable.Plugins.Scrollable],
            },
        });

        this.drake.on('drag:start', () => {
            this.registerScroller();

            for (let zone of document.querySelectorAll('[data-fred-dropzone]')) {
                zone.classList.add('fred--dropzone_highlight');
            }

            emitter.emit('fred-sidebar-hide', true);
        });

        this.drake.on('sortable:sort', evt => {
            const { over, overContainer, source } = evt.dragEvent;

            // Nothing can be dropped into the sidebar
            if (!overContainer || overContainer.classList.contains('source')) {
                evt.cancel();
                return;
            }

            // Pointer is in a nested dropzone, but the closest draggable is the block that owns that dropzone.
            // Sortable would put the placeholder next to that block; append it to the nested dropzone instead.
            if (over && !overContainer.contains(over)) {
                evt.cancel();

                if (source.parentNode !== overContainer) {
                    overContainer.appendChild(source);
                }
            }
        });

        // Drop from the sidebar: copy instead of move
        this.drake.on('drag:stop', evt => {
            const el = evt.originalSource;
            const placeholder = evt.source;

            if (!evt.sourceContainer.classList.contains('source')) return;

            // Keep the thumbnail in the sidebar; draggable removes the placeholder after this event
            evt.cancel();

            const target = placeholder.parentNode;
            if (!target || !target.dropzone || target.classList.contains('source')) return;

            const sibling = this.nextSibling(placeholder, el);

            if (evt.sourceContainer.classList.contains('elements-source')) {
                this.dropElement(el, target, sibling, placeholder);
            }

            if (evt.sourceContainer.classList.contains('blueprints-source')) {
                this.dropBlueprint(el, target, sibling);
            }
        });

        // Move of an existing block: the DOM is already updated by now
        this.drake.on('drag:stopped', evt => {
            this.removeScroller();

            for (let zone of document.querySelectorAll('[data-fred-dropzone]')) {
                zone.classList.remove('fred--dropzone_highlight');
            }

            emitter.emit('fred-sidebar-show', true);

            if (evt.sourceContainer.classList.contains('source')) return;

            const el = evt.originalSource;
            const target = el.parentNode;
            const sibling = el.nextElementSibling;

            if (target && el.fredEl && target.dropzone) {
                el.fredEl.dropzone.moveElement(el.fredEl, target.dropzone, ((sibling && sibling.fredEl) ? sibling.fredEl : null), false);
            }

            this.reloadContainers();
        });
    };

    nextSibling(placeholder, originalSource) {
        let sibling = placeholder.nextElementSibling;

        while (sibling === originalSource) {
            sibling = sibling.nextElementSibling;
        }

        return sibling;
    }

    dropElement(thumb, target, sibling, placeholder) {
        // Copy of the thumbnail stays at the drop position until the element is rendered
        const copy = thumb.cloneNode(true);
        copy.classList.remove('fred--draggable');
        copy.lastChild.elementOptions = thumb.lastChild.elementOptions;
        copy.lastChild.elementMarkup = thumb.lastChild.elementMarkup;
        target.insertBefore(copy, placeholder);

        const contentElement = new Element(copy.lastChild, target.dropzone);
        contentElement.render().then(() => {
            if (sibling === null) {
                target.dropzone.pushElement(contentElement, false);
            } else if (sibling.fredEl) {
                target.dropzone.insertBefore(contentElement, sibling.fredEl, false);
            }

            copy.parentNode.replaceChild(contentElement.wrapper, copy);

            const event = new CustomEvent('FredElementDrop', {detail: {fredEl: contentElement}});
            document.body.dispatchEvent(event);

            const jsElements = contentElement.wrapper.querySelectorAll('[data-fred-on-drop]');
            for (let jsEl of jsElements) {
                if (window[jsEl.dataset.fredOnDrop]) {
                    window[jsEl.dataset.fredOnDrop](contentElement);
                }
            }

            this.reloadContainers();
        });
    }

    dropBlueprint(thumb, target, sibling) {
        emitter.emit('fred-loading', fredConfig.lng('fred.fe.blueprints.building_content_from_blueprint'));

        loadBlueprint(thumb.lastChild.dataset.fredBlueprintId)
            .then(json => buildBlueprint(json.data, target.dropzone, sibling))
            .then(() => {
                this.reloadContainers();
                emitter.emit('fred-loading-hide');
            })
            .catch(err => {
                console.error(err);
                emitter.emit('fred-loading-hide');
            });
    }

    cancelScroll(type) {
        if (this[type + 'Scroll']) {
            clearInterval(this[type + 'Scroll']);
            this[type + 'Scroll'] = null;
            this.scrollSpeed = null;
            this.lastPosition = null;
        }
    }

    scrollWindow(e, type, breakpoints) {
        let start = false;
        let speed = null;

        breakpoints.forEach(breakpoint => {
            if (type === 'top') {
                const currentBreakpoint = e.y > (window.innerHeight - breakpoint.offset);
                start = start || currentBreakpoint;

                if (currentBreakpoint) {
                    speed = breakpoint.speed;
                }
            }  else {
                const currentBreakpoint = e.y < breakpoint.offset;
                start = start || currentBreakpoint;

                if (currentBreakpoint) {
                    speed = -1 * breakpoint.speed;
                }
            }
        });

        if (start) {
            if (this[type + 'Scroll'] && (speed !== this.scrollSpeed)) {
                clearInterval(this[type + 'Scroll']);
                this[type + 'Scroll'] = null;
            }

            if (this[type + 'Scroll'] === null) {
                this.lastPosition = window.innerHeight + window.scrollY;

                this[type + 'Scroll'] = setInterval(() => {
                    this.scrollSpeed = speed;
                    window.scrollBy(0, speed);
                    const newPosition = window.innerHeight + window.scrollY;

                    if(this.lastPosition === newPosition) {
                        this.cancelScroll(type);
                    }

                    this.lastPosition = newPosition;
                }, 5);
            }
        } else {
            this.cancelScroll(type);
        }
    }

    scrollHandler(e) {
        this.scrollWindow(e, 'top', [{offset: 60, speed: 2},{offset:30, speed: 8}]);
        this.scrollWindow(e, 'bottom', [{offset: 60, speed: 2},{offset:30, speed: 8}]);
    }

    registerScroller() {
        this.topScroll = null;
        this.bottomScroll = null;
        this.scrollSpeed = null;
        this.lastPosition = null;

        document.addEventListener('mousemove', this.scrollHandler);
    }

    removeScroller() {
        document.removeEventListener('mousemove', this.scrollHandler);
        this.cancelScroll('top');
        this.cancelScroll('bottom');
    }

    reloadContainers() {
        if (!this.drake) return;

        const current = this.drake.containers;
        const next = this.getContainers();

        const stale = current.filter(container => !next.includes(container));
        const fresh = next.filter(container => !current.includes(container));

        if (stale.length > 0) {
            this.drake.removeContainer(...stale);
        }

        if (fresh.length > 0) {
            this.drake.addContainer(...fresh);
        }
    }
}

const drake = new Drake();

export default drake;

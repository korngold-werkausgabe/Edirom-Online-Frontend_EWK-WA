/**
 *  Edirom Online
 *  Copyright (C) 2014 The Edirom Project
 *  http://www.edirom.de
 *
 *  Edirom Online is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  Edirom Online is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with Edirom Online.  If not, see <http://www.gnu.org/licenses/>.
 */
Ext.define('EdiromOnline.controller.webComponents.EdiromConnectedWorkspace', {

    extend: 'Ext.app.Controller',

    navwin: null,

    views: [
        'webComponents.EdiromConnectedWorkspace'
    ],

    init: function () {
        this.control({
            'ediromConnectedWorkspace': {
                render: this.onRendered
            },
            'ediromWindow': {
                shareRequest: this.shareWindow
            }
        });
    },

    onRendered: function (component) {
        var me = this;

        if (component.initialized) return;
        component.initialized = true;

        me.ediromConnectedWorkspace = document.querySelector("#connected-workspace");
        if (!me.ediromConnectedWorkspace) return;

        // The view loads the component's module through a script tag, so the element
        // may not be upgraded yet when the view renders.
        customElements.whenDefined('edirom-connected-workspace').then(function () {
            var workspace = me.ediromConnectedWorkspace;
            if (typeof workspace.registerStateHandler !== 'function') {
                console.warn('Connected workspace component has no state sync support (outdated version); sessions will not sync state.');
                return;
            }
            workspace.registerStateHandler({
                keys: ['edition', 'work', 'connection'],
                get: Ext.bind(me.getState, me),
                apply: Ext.bind(me.applyState, me)
            });
            if (typeof workspace.registerDocumentHandler === 'function') {
                workspace.registerDocumentHandler({ open: Ext.bind(me.openReceivedDocument, me) });
            }
        });
    },

    /**
     * Hands the document of a window over to another device of the session (the window's
     * "Send to another device" tool). The connected workspace picks the device and tells the user
     * what happens; the window is closed only once the other device has opened the document.
     * A device that shows one document at a time (Edirom Mobile) gives its own document back in
     * exchange: it opens where the window was.
     *
     * @param {EdiromOnline.view.window.Window} win
     */
    shareWindow: function (win) {
        var me = this;
        var workspace = me.ediromConnectedWorkspace;
        if (!workspace || typeof workspace.shareDocument !== 'function') return;

        var link = win.getCurrentLink();
        if (!link) return;

        workspace.shareDocument(link).then(function (result) {
            if (!result || result.status !== 'sent') return;
            var place = me.getWindowPlace(win);
            if (!win.isDestroyed) win.close();
            if (result.returnLink) me.openReturnedDocument(result.returnLink, place);
        });
    },

    /**
     * Where a window is: its position (relative to the workspace, like the window configs of
     * loadLink) and size, as it was before it was maximized, and whether it is maximized.
     */
    getWindowPlace: function (win) {
        var maximized = win.maximized === true;
        var position = maximized && win.restorePos ? win.restorePos : win.getPosition(true);
        var size = maximized && win.restoreSize ? win.restoreSize : win.getSize();
        return { x: position[0], y: position[1], width: size.width, height: size.height, maximized: maximized };
    },

    /** Opens a document another device gave back in exchange, in the place of the window that was sent. */
    openReturnedDocument: function (link, place) {
        if (!this.isOpenableLink(link)) return;
        var windows = window.loadLink(link, { useExisting: true, x: place.x, y: place.y, width: place.width, height: place.height });
        windows.each(function (win) {
            // Set again: createWindow narrows a width it thinks would not fit, measuring from the position
            // a new window would get by default rather than from this one.
            win.setSize(place.width, place.height);
            win.setPosition(place.x, place.y);
            if (place.maximized) win.maximize();
            win.toFront();
        });
    },

    /**
     * Opens a document another device of the session sent here: in the window that shows it
     * already (brought to the front, at the position of the link), or in a new one.
     *
     * @param {String} link - The document with an optional position, e.g. xmldb:exist:///db/…/source.xml#measure12
     * @return {Promise<{opened: Boolean, reason: String}>}
     */
    openReceivedDocument: function (link) {
        // Only edition documents: loadLink would open an http(s) link of a session member in a new tab.
        if (!this.isOpenableLink(link)) return Promise.resolve({ opened: false, reason: 'unsupportedLink' });

        var windows = window.loadLink(link, { useExisting: true });
        if (!windows || windows.getCount() === 0) return Promise.resolve({ opened: false, reason: 'notOpened' });

        windows.each(function (win) {
            if (win.minimized || win.hidden) win.show();
            win.toFront();
        });
        return Promise.resolve({ opened: true });
    },

    isOpenableLink: function (link) {
        return typeof link === 'string' && link.indexOf('xmldb:exist://') === 0;
    },

    /**
     * The part of this client's state that is synced through the WebSocket session.
     * `null` means "not set" (for `connection`: no concordance connection selected).
     */
    getState: function () {
        var app = this.application;
        var concordanceNavigator = app.getController('window.concordanceNavigator.ConcordanceNavigator');
        return {
            edition: app.activeEdition || null,
            work: app.activeWork || null,
            connection: (concordanceNavigator && concordanceNavigator.getWorkspaceConnection()) || null
        };
    },

    /**
     * Moves this client to a state the WebSocket server asked for. The connected workspace
     * does not report the result back as a new change, and reports what this client
     * actually ended up with if it differs from the request.
     *
     * Only the connection is applied on Desktop for now: changing the edition reloads the
     * page (which would leave the session), and Desktop has no free-exploration mode, so
     * `connection: null` is not applied either.
     */
    applyState: function (patch) {
        if (!patch || !patch.connection) return Promise.resolve();
        var concordanceNavigator = this.application.getController('window.concordanceNavigator.ConcordanceNavigator');
        if (!concordanceNavigator) return Promise.resolve();
        return concordanceNavigator.applyWorkspaceConnection(patch.connection);
    },

    /**
     * Reports this client's current state to the WebSocket session. Safe to call any time:
     * without a connected workspace (no wsURL configured) or outside a session it does
     * nothing, and values the server already knows are not sent again.
     */
    notifyStateChanged: function () {
        var workspace = this.ediromConnectedWorkspace;
        if (!workspace || typeof workspace.updateState !== 'function') return;
        workspace.updateState(this.getState());
    }
});

//@ts-ignore

(function (xhr) {
	// TODO: find a way to make this cleaner
	// graphql operation names change fairly often (UserTweets -> UserOriginalsTimeline, etc), so timeline-like
	// operations are matched by pattern instead of by exact name. keep GenericOperationRegex in content/index.ts in sync.
	const RequestRegex =
		/^https?:\/\/(?:\w+\.)?(?:twitter|x)\.com\/[\w\/\.\-\_\=]+\/(\w*Timeline|UserTweets(?:AndReplies)?|Followers|Following|Favoriters|Retweeters|UserCreatorSubscriptions|FollowersYouKnow|BlueVerifiedFollowers|UserByScreenName|UserByRestId|TweetDetail|TweetResultByRestId|timeline\/home\.json|recommendations\.json|search\/typeahead\.json|search\/adaptive\.json|blocks\/destroy\.json|mutes\/users\/destroy\.json)(?:$|\?)/;

	function emit(
		parsedUrl: RegExpExecArray,
		url: string,
		body: any,
		headers: { [k: string]: string },
		status: number,
	) {
		const event = new CustomEvent('blue-blocker-event', {
			detail: {
				parsedUrl,
				url,
				body,
				request: {
					headers,
				},
				status,
			},
		});
		/** @ts-ignore This feels bad... */
		if (window?.blueBlockerRequest) {
			/** @ts-ignore This really feels bad */
			blueBlockerRequest(event);
		} else {
			document.dispatchEvent(event);
		}
	}

	let XHR = <BlueBlockerXLMRequest>XMLHttpRequest.prototype;
	let open = XHR.open;
	let send = XHR.send;
	let setRequestHeader = XHR.setRequestHeader;
	XHR.open = function (method, url) {
		this._method = method;
		this._url = url.toString();
		this._requestHeaders = {};
		this._startTime = new Date().toISOString();
		// TODO: remove this ignore
		//@ts-ignore
		return open.apply(this, arguments);
	};
	XHR.setRequestHeader = function (header, value) {
		this._requestHeaders[header] = value;
		// TODO: remove this ignore
		//@ts-ignore
		return setRequestHeader.apply(this, arguments);
	};
	XHR.send = function (postData) {
		this.addEventListener('load', () => {
			// determine if request is a timeline/tweet-returning request
			const parsedUrl = RequestRegex.exec(this._url);
			if (this._url && parsedUrl && parsedUrl.length > 0) {
				emit(parsedUrl, this._url, this.response, this._requestHeaders, this.status);
			}
		});
		// TODO: remove this ignore
		//@ts-ignore
		return send.apply(this, arguments);
	};

	// x's web client can also use fetch for api calls, so intercept that the same way.
	// the response is cloned so the page still gets an unread body, and reading happens
	// off to the side so it can never delay or break the page's own request.
	const originalFetch = window.fetch;
	if (typeof originalFetch === 'function') {
		const headersToObject = (h: any): { [k: string]: string } => {
			const out: { [k: string]: string } = {};
			if (!h) {
				return out;
			}
			try {
				if (typeof Headers !== 'undefined' && h instanceof Headers) {
					h.forEach((value: string, key: string) => {
						out[key] = value;
					});
				} else if (Array.isArray(h)) {
					for (const [key, value] of h) {
						out[key] = String(value);
					}
				} else {
					for (const [key, value] of Object.entries(h)) {
						out[key] = String(value);
					}
				}
			} catch {
				// unreadable headers just mean we don't capture them from this request
			}
			return out;
		};

		window.fetch = function (this: any, input: RequestInfo | URL, init?: RequestInit) {
			const promise = originalFetch.apply(this, arguments as any) as Promise<Response>;
			try {
				let rawUrl: string;
				if (typeof input === 'string') {
					rawUrl = input;
				} else if (input instanceof URL) {
					rawUrl = input.href;
				} else {
					rawUrl = (input as Request).url;
				}
				// fetch is often called with a relative url, but the regex expects an absolute one
				const url = new URL(rawUrl, window.location.href).href;
				const parsedUrl = RequestRegex.exec(url);
				if (parsedUrl && parsedUrl.length > 0) {
					const headers = {
						...headersToObject(typeof input === 'object' && 'headers' in input ? input.headers : undefined),
						...headersToObject(init?.headers),
					};
					promise
						.then(response =>
							response
								.clone()
								.text()
								.then(body => emit(parsedUrl, url, body, headers, response.status)),
						)
						.catch(() => {
							// network failures and unreadable bodies are the page's problem, not ours
						});
				}
			} catch {
				// never let our own bookkeeping interfere with the page's request
			}
			return promise;
		} as typeof window.fetch;
	}
})(XMLHttpRequest);

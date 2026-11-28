import { logstr } from '../constants';
import { BlockBlueVerified } from '../shared';
import { getScreenName, getUserName, isFollowing } from '../utilities';

// X has repeatedly renamed GraphQL operations and moved the "instructions" array
// around inside response bodies. Instead of navigating a fixed path, this parser
// walks the whole response and handles every object that looks like a user, so a
// path change on X's side doesn't silently stop the extension from working.
//
// "looks like a user" is deliberately strict: __typename === 'User' and a string rest_id.

const MaxDepth = 60;
const PromotedStrings = new Set(['suggest_promoted', 'Promoted', 'promoted']);

function isUserObject(obj: any): boolean {
	return (
		obj !== null &&
		typeof obj === 'object' &&
		obj.__typename === 'User' &&
		typeof obj.rest_id === 'string'
	);
}

function usesBlueFeatures(tweet: any): boolean {
	return (
		tweet?.note_tweet?.is_expandable === true ||
		typeof tweet?.edit_control?.edit_tweet_ids?.initial_tweet_id === 'string'
	);
}

function safeIsFollowing(user: any): boolean {
	try {
		return isFollowing(user);
	} catch {
		return false;
	}
}

function isPromotedNode(node: any): boolean {
	return (
		node?.itemContent?.promotedMetadata !== undefined ||
		PromotedStrings.has(node?.clientEventInfo?.component) ||
		PromotedStrings.has(node?.clientEventInfo?.details?.timelinesDetails?.injectionType)
	);
}

/**
 * Walks a parsed response body and passes every user object found to BlockBlueVerified.
 * Returns the number of user objects handled, so callers can tell "nothing found" from "found and skipped".
 */
export function WalkForUsers(root: unknown, config: CompiledConfig, fromBlue: boolean = false): number {
	const seen = new WeakSet<object>();
	let handled = 0;

	const visit = (node: any, depth: number, promoted: boolean): void => {
		if (node === null || typeof node !== 'object' || depth > MaxDepth || seen.has(node)) {
			return;
		}
		seen.add(node);

		if (Array.isArray(node)) {
			for (const child of node) {
				visit(child, depth + 1, promoted);
			}
			return;
		}

		if (isUserObject(node)) {
			if (fromBlue) {
				node.is_blue_verified = true;
			}
			if (node.promoted_tweet === undefined) {
				node.promoted_tweet = promoted;
			}
			handled++;
			BlockBlueVerified(node as BlueBlockerUser, config);
			// user objects don't contain other users, no need to go deeper
			return;
		}

		const nowPromoted = promoted || isPromotedNode(node);

		if (node.__typename === 'Tweet') {
			const author = node.core?.user_results?.result;
			if (isUserObject(author)) {
				const usedBlue = usesBlueFeatures(node);
				author.promoted_tweet = nowPromoted;
				author.is_blue_verified = author.is_blue_verified || usedBlue;
				author.used_blue = usedBlue;

				// if someone you follow quotes or retweets a user, don't block the quoted/retweeted user
				const isQrt =
					node.legacy?.is_quote_status || node.legacy?.retweeted_status_result !== undefined;
				if (config.skipFollowingQrts && isQrt && safeIsFollowing(author)) {
					const skipped =
						node.legacy?.retweeted_status_result?.result ?? node.quoted_status_result?.result;
					const skippedUser =
						skipped?.core?.user_results?.result ?? skipped?.tweet?.core?.user_results?.result;
					try {
						console.log(
							logstr,
							`skipping ${getUserName(skippedUser)} (@${getScreenName(
								skippedUser,
							)}) because they got retweeted by someone you follow`,
						);
					} catch {
						// the skipped user's shape was unexpected, but we're skipping them anyway
					}
					// marking these as seen means the walk will never reach the quoted/retweeted tweet
					if (node.legacy?.retweeted_status_result) {
						seen.add(node.legacy.retweeted_status_result);
					}
					if (node.quoted_status_result) {
						seen.add(node.quoted_status_result);
					}
				}
			}
		}

		for (const key of Object.keys(node)) {
			visit(node[key], depth + 1, nowPromoted);
		}
	};

	visit(root, 0, false);
	return handled;
}

export function HandleShapeBasedResponse(
	e: CustomEvent<BlueBlockerEvent>,
	body: unknown,
	config: CompiledConfig,
) {
	const operation = e.detail.parsedUrl[1];
	const fromBlue = operation === 'BlueVerifiedFollowers';
	const handled = WalkForUsers(body, config, fromBlue);
	console.debug(logstr, `shape-based parsing of ${operation} found ${handled} user objects`);
	if (handled === 0) {
		console.debug(logstr, `no user objects found in ${operation} response`, body);
	}
}

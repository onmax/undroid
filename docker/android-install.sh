#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Guest side (Alpine, root): install an app into the running Android with its
# package manager, then remove the files. The page copies the file to
# /android/data/local/tmp (Android's /data/local/tmp) first.
#   android-install.sh /android/data/local/tmp/NAME.{apk,apkm,xapk,apks} [webview]
# A .apk installs as it is. The bundles (.apkm from APKMirror, .xapk from
# APKPure, .apks from SAI or bundletool) are zip files of a base APK and its
# splits (CPU, screen density, language): the base and the splits this
# device can use install together (one install session); an .xapk's game data
# (Android/obb/PACKAGE/) goes to shared storage.
# Prints the package manager's answer: "Success" or "Failure [REASON]".
# com.android.webview is the WebView provider's name, so Android would load an
# app that takes it into every app that shows web content. Only the page's own
# WebView download ("webview") may install it, and android-webview.sh trusts
# only that install or a system package.
A=/android
# Android's path of a file under /android/data
apath() { echo "/data${1#$A/data}"; }
# kwemu runs 64-bit ARM only; standalones/ holds bundletool's whole-app APKs
# for devices without split support
select_apks() {
	other='[._-](armeabi_v7a|armeabi|x86|x86_64|mips|mips64)\.apk$'
	all=$(cat)
	split=$(echo "$all" | grep -v '/standalones/') && all=$split
	if echo "$all" | grep -qiE "$other" && ! echo "$all" | grep -qiE '[._-]arm64_v8a\.apk$'; then
		return 1
	fi
	echo "$all" | grep -viE "$other" || :
}
write_splits() {
	n=0
	while IFS= read -r a; do
		n=$((n + 1))
		chmod 644 "$a"
		w=$($PM install-write -S "$(stat -c %s "$a")" "$1" "$n-$(basename "$a")" "$(apath "$a")" 2>&1 </dev/null)
		case "$w" in *Success*) ;; *) $PM install-abandon "$1" >/dev/null 2>&1; fail "writing $(basename "$a"): $w" ;; esac
	done <<EOF
$2
EOF
}
f=$1
role=$2
[ -f "$f" ] || { echo "Failure [no such file: $f]"; exit 1; }
IPID=$(ps -o pid,args | awk '$2 == "/system/bin/init" && $3 == "second_stage" {print $1; exit}')
fail() { rm -rf "$f" "${d:-}"; echo "Failure [$1]"; exit 1; }
[ -n "$IPID" ] || fail "Android is not running"
CH="nsenter -t $IPID -m -p -u -r -w"
[ "$($CH /system/bin/getprop sys.boot_completed)" = 1 ] || fail "Android is still booting"
WV=com.android.webview
WV_TRUSTED=$A/data/misc/undroid-webview.path
wv_path() { $CH /system/bin/cmd package path $WV 2>/dev/null; }
wv_system() { $CH /system/bin/cmd package list packages -s $WV 2>/dev/null | grep -qx "package:$WV"; }
wv_before=$(wv_path)
# Each install gets a new code path, so this list tells which package it was
if listed=$(mktemp); then
	trap 'rm -f "$listed"' EXIT
	$CH /system/bin/cmd package list packages -f > "$listed" 2>/dev/null || : > "$listed"
fi

case "$f" in
*.apk)
	chmod 644 "$f"
	# -r: replace an installed version; -g: grant its runtime permissions
	out=$($CH /system/bin/cmd package install -r -g "$(apath "$f")" 2>&1)
	rm -f "$f"
	;;
*)
	d=${f%.*}.d
	mkdir -p "$d"
	unzip -q -o "$f" -d "$d" >/dev/null 2>&1 || fail "not a readable app bundle (an encrypted .apkm from an old APKMirror?)"
	rm -f "$f"
	all=$(find "$d" -name '*.apk' | sort)
	[ -n "$all" ] || fail "no APK in the bundle"
	apks=$(echo "$all" | select_apks) || fail "INSTALL_FAILED_NO_MATCHING_ABIS: the bundle has no 64-bit ARM (arm64-v8a) code"
	[ -n "$apks" ] || fail "no APK in the bundle"
	# One install session for all of them: create, write each, commit
	PM="$CH /system/bin/cmd package"
	out=$($PM install-create -r -g 2>&1)
	sid=$(echo "$out" | sed -n 's/.*\[\([0-9]*\)\].*/\1/p')
	[ -n "$sid" ] || fail "install session: $out"
	write_splits "$sid" "$apks"
	out=$($PM install-commit "$sid" 2>&1)
	# Game data (.xapk): Android/obb/PACKAGE/ to the shared storage
	if [ -d "$d/Android/obb" ] && echo "$out" | grep -q Success; then
		mkdir -p $A/data/media/0/Android/obb
		cp -r "$d/Android/obb/." $A/data/media/0/Android/obb/
		chown -R 1023:1023 $A/data/media/0/Android/obb # media_rw
	fi
	rm -rf "$d"
	;;
esac
case "$out" in *Success*)
	wv_now=$(wv_path)
	if [ -n "$wv_now" ] && [ "$wv_now" != "$wv_before" ] && ! wv_system; then
		if [ "$role" = webview ]; then
			echo "$wv_now" > $WV_TRUSTED
			$CH /system/bin/cmd package enable $WV > /dev/null 2>&1
			why=$($CH /system/bin/cmd webviewupdate set-webview-implementation $WV 2>&1) || fail "Android does not use it: $why"
		else
			msg="$WV is the WebView provider's name: only the page's own WebView may use it"
			if ! $CH /system/bin/cmd package uninstall $WV 2>&1 | grep -q Success; then
				if $CH /system/bin/cmd package disable $WV 2>&1 | grep -q "new state: disabled"; then
					msg="$msg; removing it failed, so it is disabled"
				else
					msg="$msg; removing and disabling it failed"
				fi
			fi
			echo "Failure [$msg]"
			exit 1
		fi
	fi
	# Android skips the install-time dexopt of debuggable apps, so ART would
	# verify every class at each start (seconds under emulation). No-op for an
	# app the install already compiled.
	if [ -s "$listed" ]; then
		for p in $($CH /system/bin/cmd package list packages -f 2>/dev/null | grep -vxFf "$listed" | sed 's/.*=//'); do
			$CH /system/bin/cmd package compile -m verify "$p" > /dev/null 2>&1
		done
	fi
	;;
esac
echo "$out" | tail -1
case "$out" in *Success*) exit 0 ;; esac
exit 1

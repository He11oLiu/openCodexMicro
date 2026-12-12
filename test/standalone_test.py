import importlib.util
import io
import json
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import Mock, patch

MODULE_PATH = Path(__file__).parents[1] / "standalone" / "d200.py"
SPEC = importlib.util.spec_from_file_location("d200", MODULE_PATH)
D200 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(D200)


class ProtocolTests(unittest.TestCase):
    def test_idle_button_read_uses_blocking_timeout(self):
        device = object.__new__(D200.D200)
        device.handle = Mock()
        device.handle.read.return_value = []
        self.assertIsNone(device.read_button())
        device.handle.read.assert_called_once_with(D200.REPORT_SIZE, 50)

    def test_default_theme_contains_every_runtime_surface(self):
        expected_tasks = {"idle", "thinking", "complete", "input", "error"}
        expected_surfaces = set(D200.ACTION_KEYS.values()) | {"usage"}
        theme_path = Path(__file__).parents[1] / "standalone" / "icon-theme.default.json"
        theme = json.loads(theme_path.read_text())
        self.assertEqual(set(theme["tasks"]), expected_tasks)
        self.assertEqual(set(theme["surfaces"]), expected_surfaces)
        for section, names in (
            ("tasks", expected_tasks),
            ("surfaces", expected_surfaces),
        ):
            for name in names:
                self.assertTrue(
                    (theme_path.parent / theme[section][name]).is_file(),
                    f"missing {section}.{name}",
                )

    def test_packet_header_and_endianness(self):
        result = D200.packet(0x000A, b"75")
        self.assertEqual(len(result), 1024)
        self.assertEqual(result[:4], b"||\x00\x0a")
        self.assertEqual(struct.unpack("<I", result[4:8])[0], 2)
        self.assertEqual(result[8:10], b"75")

    def test_keep_alive_payload_fits_one_report(self):
        payload = b"0|0|0|21:45:00|0"
        result = D200.packet(0x0006, payload)
        self.assertEqual(result[:4], b"||\x00\x06")
        self.assertEqual(result[8 : 8 + len(payload)], payload)

    def test_profile_contains_all_buttons(self):
        result = D200.make_profile({0: b"png-zero", 5: b"png-five"})
        with zipfile.ZipFile(io.BytesIO(result)) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            self.assertEqual(len(manifest), 14)
            self.assertTrue(manifest["0_0"]["ViewParam"][0]["Icon"])
            self.assertTrue(manifest["0_1"]["ViewParam"][0]["Icon"])
            self.assertEqual(manifest["1_0"]["ViewParam"][0]["Icon"], "")

    def test_partial_profile_contains_only_changed_buttons(self):
        result = D200.make_valid_profile(
            {2: b"png-two", 6: b"png-six"},
            partial=True,
        )
        with zipfile.ZipFile(io.BytesIO(result)) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            self.assertEqual(set(manifest), {"2_0", "1_1"})

    def test_status_mapping(self):
        self.assertEqual(D200.normalize_status("working"), "thinking")
        self.assertEqual(D200.normalize_status("input"), "input")
        self.assertEqual(D200.normalize_status("requires-input"), "input")
        self.assertEqual(D200.normalize_status("done"), "complete")
        self.assertEqual(D200.normalize_status("error"), "error")
        self.assertEqual(D200.normalize_status("failed"), "error")

    def test_native_layout_uses_first_five_keys_and_second_row_actions(self):
        self.assertEqual(D200.ACTIVE_SLOTS, 5)
        self.assertEqual(D200.USAGE_DISPLAY_KEY, 6)
        self.assertEqual(
            D200.ACTION_KEYS,
            {
                5: "fast",
                7: "pin",
                8: "new",
                9: "fork",
                10: "steer",
                11: "mic",
                12: "submit",
            },
        )
        self.assertEqual(D200.FOCUS_KEY, 13)

    def test_icon_digest_ignores_selection_and_subpercent_usage_changes(self):
        state = {
            "connected": True,
            "selected": "thread-a",
            "slots": [
                {
                    "threadKey": "thread-a",
                    "title": "Build",
                    "status": "thinking",
                    "selected": True,
                }
            ],
            "usage": {
                "windows": [
                    {"kind": "weekly", "remainingPercent": 79.41},
                    {"kind": "five-hour", "remainingPercent": 92.2},
                ]
            },
        }
        changed = {
            **state,
            "selected": "thread-b",
            "slots": [{**state["slots"][0], "selected": False}],
            "usage": {
                "windows": [
                    {"kind": "weekly", "remainingPercent": 79.49},
                    {"kind": "five-hour", "remainingPercent": 92.3},
                ]
            },
        }
        self.assertEqual(D200.icon_digest(state), D200.icon_digest(changed))

    def test_icon_digest_changes_when_rendered_usage_changes(self):
        state = {
            "connected": True,
            "slots": [],
            "usage": {
                "windows": [{"kind": "weekly", "remainingPercent": 79.49}]
            },
        }
        changed = {
            **state,
            "usage": {
                "windows": [{"kind": "weekly", "remainingPercent": 80.51}]
            },
        }
        self.assertNotEqual(D200.icon_digest(state), D200.icon_digest(changed))

    def test_unavailable_usage_is_not_rendered_from_stale_windows(self):
        stale = {
            "usage": {
                "windows": [{"kind": "weekly", "remainingPercent": 79}]
            },
            "usageAvailable": False,
        }
        self.assertIsNone(D200.available_usage(stale))
        self.assertEqual(
            D200.available_usage({**stale, "usageAvailable": True}),
            stale["usage"],
        )
        self.assertEqual(
            D200.icon_digest(stale),
            D200.icon_digest({"usage": None, "usageAvailable": False}),
        )
        self.assertNotEqual(
            D200.icon_digest(stale),
            D200.icon_digest({**stale, "usageAvailable": True}),
        )

    def test_five_hour_only_usage_is_not_displayable_as_weekly(self):
        five_hour_only = {
            "usage": {
                "windows": [{"kind": "five-hour", "remainingPercent": 79}]
            },
            "usageAvailable": True,
        }
        self.assertIsNone(D200.available_usage(five_hour_only))
        self.assertEqual(
            D200.icon_digest(five_hour_only),
            D200.icon_digest({"usage": None, "usageAvailable": False}),
        )

    def test_malformed_sibling_usage_windows_do_not_break_weekly_display(self):
        state = {
            "usage": {
                "windows": [
                    "unexpected-shape",
                    {"kind": "weekly", "remainingPercent": 79},
                ]
            },
            "usageAvailable": True,
        }
        self.assertEqual(D200.available_usage(state), state["usage"])
        self.assertIsInstance(D200.icon_digest(state), str)

    def test_boolean_weekly_remaining_percent_is_not_displayable(self):
        state = {
            "usage": {
                "windows": [{"kind": "weekly", "remainingPercent": True}]
            },
            "usageAvailable": True,
        }
        self.assertIsNone(D200.available_usage(state))

    def test_current_remaining_percent_is_displayed_without_prediction(self):
        state = {
            "usage": {
                "windows": [{"kind": "weekly", "remainingPercent": 80}]
            },
            "usageAvailable": True,
        }
        self.assertEqual(D200.available_usage(state), state["usage"])
        self.assertEqual(D200.weekly_remaining_percent(state["usage"]), 80)

    def test_used_percent_is_not_mislabeled_as_remaining(self):
        state = {
            "usage": {
                "windows": [{"kind": "weekly", "usedPercent": 20}]
            },
            "usageAvailable": True,
        }
        self.assertIsNone(D200.available_usage(state))

    def test_icon_digest_ignores_title_when_task_keys_do_not_render_text(self):
        state = {
            "connected": True,
            "slots": [
                {
                    "threadKey": "thread-a",
                    "title": "Temporary title",
                    "status": "thinking",
                }
            ],
            "usage": {"windows": []},
        }
        changed = {
            **state,
            "slots": [{**state["slots"][0], "title": "Final title"}],
        }
        self.assertEqual(D200.icon_digest(state), D200.icon_digest(changed))

    def test_host_change_updates_mapping_even_if_pixels_do_not_change(self):
        slot = {"threadKey": "thread-a", "status": "thinking"}
        remote = {"slots": [{**slot, "hostId": "renderer"}]}
        local = {"slots": [{**slot, "hostId": "local"}]}
        self.assertNotEqual(D200.icon_digest(remote), D200.icon_digest(local))

    def test_profile_reports_reconstruct_payload(self):
        profile = bytes(range(256)) * 9
        reports = list(D200.D200.profile_reports(object(), profile))
        self.assertEqual(len(reports), 3)
        self.assertEqual(reports[0][:2], b"||")
        self.assertEqual(struct.unpack("<I", reports[0][4:8])[0], len(profile))
        reconstructed = reports[0][8:] + b"".join(reports[1:])
        self.assertEqual(reconstructed[: len(profile)], profile)

    def test_partial_profile_uses_dedicated_firmware_command(self):
        profile = b"partial-profile"
        reports = list(
            D200.D200.profile_reports(object(), profile, partial=True)
        )
        self.assertEqual(reports[0][:4], b"||\x00\x0d")
        self.assertEqual(
            struct.unpack("<I", reports[0][4:8])[0],
            len(profile),
        )

    def test_partial_update_does_not_build_full_cache_on_display_path(self):
        old_icons = {0: b"old-zero", 1: b"same-one"}
        old_digests = {
            index: D200.hashlib.sha256(icon).hexdigest()
            for index, icon in old_icons.items()
        }
        new_icons = {0: b"new-zero", 1: b"same-one"}
        calls = []

        def build(icons, partial=False):
            calls.append((icons, partial))
            return b"wire"

        with patch.object(D200, "make_valid_profile", side_effect=build):
            profile, _, partial = D200.build_display_update(
                new_icons,
                "applied-digest",
                old_digests,
            )
        self.assertEqual(profile, b"wire")
        self.assertTrue(partial)
        self.assertEqual(calls, [({0: b"new-zero"}, True)])

    def test_usb_hotplug_discovery_backs_off_after_fast_retry(self):
        missing = D200.D200NotFoundError("not connected")
        self.assertEqual(
            D200.reconnect_delay(missing, 1),
            0.5,
        )
        self.assertEqual(D200.reconnect_delay(missing, 2), 1.0)
        self.assertEqual(D200.reconnect_delay(missing, 100), 5.0)
        self.assertEqual(D200.reconnect_delay(OSError("write failed"), 100), 10.0)

    def test_missing_usb_device_does_not_launch_codex(self):
        native = Mock()
        with (
            patch.dict(D200.sys.modules, {"native_codex": native}),
            patch.object(D200.signal, "signal"),
            patch.object(D200, "load_cached_digest", return_value=""),
            patch.object(D200, "D200", side_effect=D200.D200NotFoundError()),
            self.assertRaises(D200.D200NotFoundError),
        ):
            D200.run(once=True)
        native.CodexStateAdapter.assert_not_called()

    def test_state_diagnostic_waits_for_initial_usage_and_emits_only_json(self):
        native = Mock()
        adapter = native.CodexStateAdapter.return_value
        ready = {"connected": True, "usagePending": False, "usageAvailable": True}
        adapter.wait_for_change.side_effect = [
            (0, {"connected": False}),
            (1, {"connected": True, "usagePending": True}),
            (2, ready),
        ]
        adapter.close.side_effect = lambda: print("monitor closed")
        with (
            patch.dict(D200.sys.modules, {"native_codex": native}),
            patch.object(D200.sys, "argv", ["d200.py", "--state"]),
            patch.object(D200.sys, "stdout", new_callable=io.StringIO) as output,
            patch.object(D200.sys, "stderr", new_callable=io.StringIO) as logs,
        ):
            self.assertEqual(D200.main(), 0)
            self.assertEqual(json.loads(output.getvalue()), ready)
            self.assertIn("monitor closed", logs.getvalue())
        native.NativeCodex.assert_not_called()

    def test_state_diagnostic_returns_connected_slots_on_usage_timeout(self):
        adapter = Mock()
        pending = {"connected": True, "usagePending": True, "slots": [{}]}
        adapter.wait_for_change.return_value = (1, pending)
        self.assertEqual(D200.wait_for_initial_snapshot(adapter), pending)
        self.assertEqual(adapter.wait_for_change.call_count, 2)
        self.assertLessEqual(adapter.wait_for_change.call_args.kwargs["timeout"], 5)

    def test_disconnect_and_one_shot_exit_release_adapter(self):
        for error in [None, OSError("read error")]:
            native = Mock()
            device = Mock()
            device.read_button.return_value = None
            device.read_button.side_effect = error
            with (
                self.subTest(error=error),
                patch.dict(D200.sys.modules, {"native_codex": native}),
                patch.object(D200.signal, "signal"),
                patch.object(D200.sys, "stdout"),
                patch.object(D200, "read_display_cache", return_value={}),
                patch.object(D200, "D200", return_value=device),
            ):
                if error:
                    with self.assertRaisesRegex(OSError, "read error"):
                        D200.run(once=True, output_writes=False)
                else:
                    D200.run(once=True, output_writes=False)
                native.CodexStateAdapter.return_value.close.assert_called_once()
                device.close.assert_called_once()

    def test_reconnect_does_not_reuse_old_dispatcher_or_queued_agent(self):
        old_device, new_device = Mock(), Mock()
        old_adapter, new_adapter = Mock(), Mock()
        old_pool, new_pool = Mock(), Mock()
        native = Mock()
        native.CodexStateAdapter.side_effect = [old_adapter, new_adapter]
        handlers = []
        blocked = D200.threading.Event()
        release = D200.threading.Event()
        opened = D200.threading.Event()
        dispatchers = []

        def slow_action(*args, **kwargs):
            dispatchers.append(D200.threading.current_thread())
            blocked.set()
            release.wait(timeout=5)

        def unplug():
            self.assertTrue(blocked.wait(timeout=1))
            raise OSError("disconnected")

        def reconnect():
            # The old dispatcher missed the bounded join. Its in-flight
            # request returns only after a new action queue exists.
            release.set()
            dispatchers[0].join(timeout=0.5)
            self.assertFalse(dispatchers[0].is_alive())
            # Also simulate a pool job already taken before cancellation.
            run_agent, *args = old_pool.submit.call_args.args
            run_agent(*args)
            old_adapter.open_thread.assert_not_called()
            new_adapter.open_thread.assert_not_called()
            return (0, True)

        def finish():
            self.assertTrue(opened.wait(timeout=1))
            handlers[0]()

        old_adapter.desktop_action.side_effect = slow_action
        new_adapter.open_thread.side_effect = lambda *args, **kwargs: opened.set()
        new_pool.submit.side_effect = lambda task, *args: task(*args)
        old_reads = iter([lambda: (0, True), lambda: (8, True), unplug])
        new_reads = iter([reconnect, finish])
        old_device.read_button.side_effect = lambda _: next(old_reads)()
        new_device.read_button.side_effect = lambda _: next(new_reads)()
        with (
            patch.dict(D200.sys.modules, {"native_codex": native}),
            patch.object(D200.signal, "signal", side_effect=lambda _, fn: handlers.append(fn)),
            patch.object(D200.sys, "stdout"),
            patch.object(D200.sys, "stderr"),
            patch.object(D200, "read_display_cache", return_value={}),
            patch.object(D200, "load_cached_routes", side_effect=[
                [{"threadKey": "old"}], [{"threadKey": "new"}],
            ]),
            patch.object(D200, "reconnect_delay", return_value=0),
            patch.object(D200, "D200", side_effect=[old_device, new_device]),
            patch.object(D200, "ThreadPoolExecutor", side_effect=[old_pool, new_pool]),
        ):
            D200.run(output_writes=False)
        new_adapter.open_thread.assert_called_once_with("new", host_id=None, title="")
        old_pool.shutdown.assert_called_once_with(wait=False, cancel_futures=True)

    def test_disconnect_releases_held_mic_once_before_adapter_close(self):
        for physical_release in (False, True):
            native = Mock()
            device = Mock()
            adapter = native.CodexStateAdapter.return_value
            delivered = D200.threading.Event()
            phases = []

            def observe(action, pressed):
                phases.append((action, pressed))
                if pressed != physical_release:
                    delivered.set()

            def unplug():
                self.assertTrue(delivered.wait(timeout=1))
                raise OSError("disconnected")

            adapter.desktop_action.side_effect = observe
            adapter.close.side_effect = lambda: phases.append("closed")
            events = [lambda: (11, True)]
            if physical_release:
                events.append(lambda: (11, False))
            events.append(unplug)
            device.read_button.side_effect = lambda _: events.pop(0)()
            with (
                self.subTest(physical_release=physical_release),
                patch.dict(D200.sys.modules, {"native_codex": native}),
                patch.object(D200.signal, "signal"),
                patch.object(D200.sys, "stdout"),
                patch.object(D200, "read_display_cache", return_value={}),
                patch.object(D200, "D200", return_value=device),
                self.assertRaisesRegex(OSError, "disconnected"),
            ):
                D200.run(once=True, output_writes=False)
            self.assertEqual(phases, [("mic", True), ("mic", False), "closed"])

    def test_usb_reconnect_forgets_every_applied_key_digest(self):
        digest, keys = D200.display_baseline_after_connect(
            True,
            "previous-frame",
            {0: "key-zero", 11: "mic"},
        )
        self.assertEqual(digest, "")
        self.assertEqual(keys, {})

    def test_daemon_restart_forces_a_complete_display_baseline(self):
        digest, keys = D200.display_baseline_after_connect(
            False,
            "previous-frame",
            {0: "key-zero"},
        )
        self.assertEqual(digest, "")
        self.assertEqual(keys, {})

    def test_action_failure_is_isolated_from_the_next_key(self):
        adapter = Mock()
        adapter.desktop_action.side_effect = [RuntimeError("bridge 503"), None]
        with patch.object(D200.sys, "stderr"):
            self.assertFalse(D200.dispatch_surface_action(adapter, 10, True))
        self.assertTrue(D200.dispatch_surface_action(adapter, 12, True))
        self.assertEqual(
            adapter.desktop_action.call_args_list,
            [
                unittest.mock.call("steer", pressed=True),
                unittest.mock.call("submit", pressed=True),
            ],
        )

    def test_stale_agent_press_is_not_dispatched(self):
        adapter = Mock()
        route = {
            "threadKey": "thread-stale",
            "hostId": "host-a",
            "title": "Stale task",
        }

        dispatched = D200.dispatch_queued_action(
            adapter,
            0,
            True,
            route,
            captured_at=100.0,
            now=102.001,
        )

        self.assertEqual(dispatched, "expired")
        adapter.open_thread.assert_not_called()

    def test_agent_expiration_is_checked_after_executor_backlog(self):
        adapter = Mock()
        worker_started = D200.threading.Event()
        release_worker = D200.threading.Event()
        clock = [100.0]

        def block_worker():
            worker_started.set()
            release_worker.wait(1.0)

        with D200.ThreadPoolExecutor(max_workers=1) as executor:
            executor.submit(block_worker)
            self.assertTrue(worker_started.wait(1.0))
            future = executor.submit(
                lambda: D200.dispatch_queued_action(
                    adapter,
                    0,
                    True,
                    {"threadKey": "thread-stale"},
                    captured_at=100.0,
                    now=clock[0],
                )
            )
            clock[0] = 102.001
            release_worker.set()
            outcome = future.result(timeout=1.0)

        self.assertEqual(outcome, "expired")
        adapter.open_thread.assert_not_called()

    def test_stale_surface_press_is_dropped_but_release_is_preserved(self):
        adapter = Mock()

        press_dispatched = D200.dispatch_queued_action(
            adapter,
            12,
            True,
            None,
            captured_at=100.0,
            now=102.001,
        )
        release_dispatched = D200.dispatch_queued_action(
            adapter,
            12,
            False,
            None,
            captured_at=100.0,
            now=110.0,
        )

        self.assertEqual(press_dispatched, "expired")
        self.assertEqual(release_dispatched, "dispatched")
        adapter.desktop_action.assert_called_once_with("submit", pressed=False)

    def test_queued_surface_action_reports_adapter_failure(self):
        adapter = Mock()
        adapter.desktop_action.side_effect = RuntimeError("bridge 503")

        with patch.object(D200.sys, "stderr"):
            outcome = D200.dispatch_queued_action(
                adapter,
                12,
                True,
                None,
                captured_at=100.0,
                now=100.1,
            )

        self.assertEqual(outcome, "failed")

    def test_action_failure_survives_broken_error_stream(self):
        adapter = Mock()
        adapter.desktop_action.side_effect = RuntimeError("bridge 503")
        broken_stderr = Mock()
        broken_stderr.write.side_effect = OSError("closed")
        with patch.object(D200.sys, "stderr", broken_stderr):
            self.assertFalse(D200.dispatch_surface_action(adapter, 10, True))

    def test_every_action_preserves_press_and_release_phases(self):
        adapter = Mock()
        for index in sorted(D200.ACTION_KEYS):
            self.assertTrue(D200.dispatch_surface_action(adapter, index, True))
            self.assertTrue(D200.dispatch_surface_action(adapter, index, False))
        self.assertEqual(
            adapter.desktop_action.call_args_list,
            [
                unittest.mock.call(D200.ACTION_KEYS[index], pressed=pressed)
                for index in sorted(D200.ACTION_KEYS)
                for pressed in (True, False)
            ],
        )

    def test_cached_button_mapping_survives_profile_version_upgrade(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "cache.json"
            cache.write_text(
                json.dumps(
                    {
                        "profileVersion": D200.PROFILE_VERSION - 1,
                        "threadIds": ["thread-a", "thread-b"],
                    }
                )
            )
            with patch.object(D200, "CACHE_PATH", cache):
                self.assertEqual(
                    D200.load_cached_slots(),
                    ["thread-a", "thread-b"],
                )
                self.assertIsNone(D200.load_cached_routes()[0]["hostId"])

    def test_cache_preserves_physical_slot_indices_and_hosts_without_titles(self):
        routes = [
            {"threadKey": "first", "hostId": "local", "title": "First draft"},
            {},
            {"threadKey": "third", "hostId": "remote-a", "title": "Private draft"},
        ]
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "cache.json"
            with patch.object(D200, "CACHE_PATH", cache):
                D200.save_cached_digest("frame", routes, {0: "image"})
                self.assertNotIn("draft", cache.read_text())
                self.assertEqual(D200.load_cached_slots(), ["first", "", "third"])
                recovered = D200.load_cached_routes()
        adapter = Mock()
        D200.dispatch_queued_action(adapter, 2, True, recovered[2], 100, 100)
        adapter.open_thread.assert_called_once_with("third", host_id="remote-a", title="")

    def test_invalid_cache_shape_does_not_break_reconnect(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "cache.json"
            with patch.object(D200, "CACHE_PATH", cache):
                for value in (None, [], {"threadIds": "invalid", "keyDigests": []}):
                    cache.write_text(json.dumps(value))
                    self.assertEqual(D200.load_cached_digest(), "")
                    self.assertEqual(D200.load_cached_routes(), [])
                    self.assertEqual(D200.load_cached_key_digests(), {})


if __name__ == "__main__":
    unittest.main()

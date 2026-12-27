import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("observe_storage", Path(__file__).with_name("observe-vibeon-storage.py"))
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)

class StorageAuditTest(unittest.TestCase):
    def test_retention(self):
        d, s = "sha256:" + "a"*64, "b"*40
        t = "vibeon-retained:sha256-" + "a"*64
        l = {"io.vibeon.recipe-revision":"c"*40}
        h = {d:s}
        cases = [
          (s,[t],[],l,0,set(),h,"eligible_exact_retained_tag"),
          (s,[t],[],l,0,{d},h,"protected"),
          (s,[t],[],l,1,set(),h,"container_reference"),
          (s,[t,"other:latest"],[],l,0,set(),h,"extra_or_missing_tag"),
          (s,[t],["other@"+d],l,0,set(),h,"external_digest"),
          (s,[t],[],l,0,set(),{},"unregistered"),
          ("c"*40,[t],[],l,0,set(),h,"revision_mismatch"),
          (s,[t],[],{},0,set(),h,"recipe_mismatch"),
        ]
        for revision,tags,digests,labels,containers,protected,history,expected in cases:
            with self.subTest(expected=expected):
                self.assertEqual(a.eligible_reason(d,revision,tags,digests,labels,containers,protected,history),expected)

    def test_individual_failures_do_not_nominate_for_cleanup(self):
        d, s = "sha256:"+"a"*64, "b"*40
        tag = "vibeon-retained:sha256-"+"a"*64
        metadata = (d,[tag],[],{"org.opencontainers.image.revision":s,"io.vibeon.recipe-revision":"c"*40})
        def docker(*args):
            if args[0] == "ps":
                return ""
            return "1024"
        def metadata_ok(*args):
            return metadata
        def bad_metadata(*args):
            raise ValueError("invalid metadata")
        def no_size(*args):
            return "" if args[0] == "ps" else "<no value>"
        def no_references(*args):
            if args[0] == "ps":
                raise OSError("unavailable")
            return "1024"
        self.assertEqual(a.classify_image(d,docker,metadata_ok,set(),{d:s},{})["classification"], "eligible_exact_retained_tag")
        self.assertEqual(a.classify_image(d,no_size,metadata_ok,set(),{d:s},{})["classification"], "unclassified_size")
        self.assertEqual(a.classify_image(d,no_size,metadata_ok,{d},{d:s},{})["classification"], "protected")
        self.assertEqual(a.classify_image(d,docker,bad_metadata,set(),{d:s},{})["classification"], "unclassified_metadata")
        self.assertEqual(a.classify_image(d,no_references,metadata_ok,set(),{d:s},{})["classification"], "unclassified_container_refs")
        self.assertEqual(a.classify_image(d,docker,lambda *_: ("wrong",[],[],{}),set(),{d:s},{})["classification"], "unclassified_image_id")

    def test_known_delivery_alias_exact_pair_only(self):
        d, rev, recipe = "sha256:"+"a"*64, "b"*40, "c"*40
        retained = "vibeon-retained:sha256-"+"a"*64
        alias = "vibeon-delivery:" + rev[:12] + "-" + recipe[:12]
        release = "vibeon-release:"+rev
        labels = {"org.opencontainers.image.revision":rev,"io.vibeon.recipe-revision":recipe}
        self.assertEqual(a.known_alias_pair(d,rev,[alias,retained],[],labels), "delivery")
        self.assertEqual(a.known_alias_pair(d,rev,[retained,release],None,labels), "release")
        self.assertEqual(a.known_alias_pair(d,rev,[alias,retained],["vibeon-delivery@"+d],labels), "delivery")
        for tags,digests in (([retained,alias,"other:tag"],[]),([retained,"vibeon-delivery:wrong"],[]),([retained,alias],["external@"+d]),([retained],[])):
            self.assertIsNone(a.known_alias_pair(d,rev,tags,digests,labels))
        self.assertIsNone(a.known_alias_pair(d,rev,[retained,alias],[],{}))

    def test_manifest_digest_resolution_only_for_known_aliases(self):
        d, rev, recipe = "sha256:"+"a"*64, "b"*40, "c"*40
        retained = "vibeon-retained:sha256-"+"a"*64
        alias = "vibeon-delivery:" + rev[:12] + "-" + recipe[:12]
        labels = {"org.opencontainers.image.revision":rev,"io.vibeon.recipe-revision":recipe}
        refs = ["vibeon-retained@sha256:"+"d"*64, "vibeon-delivery@sha256:"+"e"*64]
        seen=[]
        def inspect(*args):
            seen.append(args[-1])
            return d
        evidence = a.alias_evidence(d,rev,[retained,alias],refs,labels,inspect)
        self.assertEqual(evidence["exact_tag_pair"], "delivery")
        self.assertTrue(evidence["digest_refs_verified"])
        self.assertEqual(seen,refs)
        self.assertFalse(a.alias_evidence(d,rev,[retained,alias],refs,labels,lambda *_:"other")["digest_refs_verified"])
        seen.clear()
        evidence = a.alias_evidence(d,rev,[retained,alias],refs+["foreign/repo@sha256:"+"f"*64],labels,inspect)
        self.assertFalse(evidence["digest_refs_verified"])
        self.assertEqual(seen,[])
        self.assertIn("unknown",evidence["digest_families"])
        self.assertIsNone(a.alias_evidence(d,rev,[retained,"unrelated:latest"],refs,labels,inspect)["exact_tag_pair"])

    def test_scoped_reference_report_never_resolves_external_names(self):
        d = "sha256:"+"1"*64
        names = ["vibeon-retained:sha256-"+"1"*64, "docker.io/library/vibeon-release:"+"2"*40]
        refs = ["vibeon-retained@sha256:"+"3"*64, "moby-dangling@sha256:"+"3"*64]
        calls = []
        def inspect(*args):
            calls.append(args[-1])
            return d
        good = a.scoped_reference_report(d,names,refs,inspect)
        self.assertTrue(good["all_scoped"] and good["all_resolve_to_image"])
        self.assertEqual(calls,names+refs)
        self.assertFalse(a.scoped_reference_report(d,names,refs,lambda *_:"different")["all_resolve_to_image"])
        calls.clear()
        bad = a.scoped_reference_report(d,names+["foreign:latest"],refs,inspect)
        self.assertFalse(bad["all_scoped"])
        self.assertEqual(calls,[])
        self.assertNotIn("foreign",str(bad))
        self.assertEqual(len(a.SCOPED_IMAGE_IDS),8)
        scoped = sorted(a.SCOPED_IMAGE_IDS)[0]
        calls.clear()
        unknown = "legacy/release:example"
        invalid = "https://user:password@host"
        report = a.scoped_reference_report(scoped,[unknown,invalid],[],inspect)
        self.assertFalse(report["all_scoped"] or report["all_resolve_to_image"])
        self.assertEqual(calls,[])
        self.assertNotIn(unknown,str(report))
        self.assertNotIn("password",str(report))
        self.assertEqual(len(report["refs"][0]["sealed_ref"]),512)
        self.assertIsNone(report["refs"][1]["sealed_ref"])
        self.assertNotIn("sealed_ref",str(a.scoped_reference_report(d,[unknown],[],inspect)))
        self.assertNotEqual(a.sealed_review_ref(unknown),a.sealed_review_ref(unknown))

    def test_only_target_image_size(self):
        d = "sha256:"+"a"*64
        data = "Images space usage:\nREPOSITORY TAG IMAGE ID CREATED SIZE SHARED SIZE UNIQUE SIZE CONTAINERS\nvibeon-retained test aaaaaaaaaaaa 2 days ago 1.5GB 1.1GB 400MB 0\nother unknown bbbbbbbbbbbb 6 days ago 3GB 1GB 2GB 0\nContainers space usage:\n"
        self.assertEqual(a.unique_sizes(data,{d}), {d:"400MB"})
        self.assertEqual(a.unique_sizes(data,{d,"sha256:"+"a"*12+"b"*52}),{})


    def test_backup_stream_counts_and_partial_failure(self):
        contents = [b'COPY public."Answer" (id,"teacherReview") FROM stdin;\n',
                    b'a\t\\N\n', b'b\t{}\n', b'\\.\n',
                    b'COPY public."LessonInstance" (id,status) FROM stdin;\n',
                    b'a\tDONE\n', b'b\tPLANNED\n', b'\\.\n']
        for t in ["Homework","LessonTemplate","Task"]:
            contents += [('COPY public."' + t + '" (id) FROM stdin;\n').encode(), b'row\n', b'\\.\n']
        self.assertEqual(a.copy_counts(contents), {"lessons":2, "done_lessons":1, "answers":2, "teacher_reviews":1, "homework":1, "templates":1, "tasks":1})
        with self.assertRaises(ValueError):
            a.copy_counts(contents[:-1])

if __name__ == "__main__": unittest.main()

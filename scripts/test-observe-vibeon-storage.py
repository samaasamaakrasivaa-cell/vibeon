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

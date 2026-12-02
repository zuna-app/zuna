package api

import "golang.org/x/sys/windows"

// diskSpace is how much of the disk holding a path is free for this program, and how
// big that disk is.
func diskSpace(path string) (free, total uint64, err error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, 0, err
	}
	var totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(name, &free, &total, &totalFree); err != nil {
		return 0, 0, err
	}
	return free, total, nil
}

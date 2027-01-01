// One process, one bounded request. Authentication and the root-owned temporary
// executable are the coordinator's responsibility; this binary never elevates,
// installs anything, reads a journal, or executes a plugin or shell command.
#import <Foundation/Foundation.h>
#include <CommonCrypto/CommonDigest.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <mach-o/dyld.h>
#include <pwd.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/select.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { RequestLimit = 16 * 1024, EncodedLimit = 4 * ((RequestLimit + 2) / 3), DepthLimit = 128,
       ManifestLimit = 2 * 1024 * 1024, BatchLimit = 1000, ChildOutputLimit = 1024,
       BatchOutputLimit = 1024 * 1024 };
static const uint64_t MaxSafeInteger = UINT64_C(9007199254740991);
static const int DirectoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC;

static const char *ErrorSymbol(int code) {
    switch (code) {
        case EPERM: return "EPERM";
        case ENOENT: return "ENOENT";
        case EINTR: return "EINTR";
        case EIO: return "EIO";
        case EBADF: return "EBADF";
        case EAGAIN: return "EAGAIN";
        case ENOMEM: return "ENOMEM";
        case EACCES: return "EACCES";
        case EBUSY: return "EBUSY";
        case EEXIST: return "EEXIST";
        case EXDEV: return "EXDEV";
        case ENOTDIR: return "ENOTDIR";
        case EISDIR: return "EISDIR";
        case EINVAL: return "EINVAL";
        case ENFILE: return "ENFILE";
        case EMFILE: return "EMFILE";
        case EFBIG: return "EFBIG";
        case ENOSPC: return "ENOSPC";
        case EROFS: return "EROFS";
        case EMLINK: return "EMLINK";
        case EPIPE: return "EPIPE";
        case ELOOP: return "ELOOP";
        case ENAMETOOLONG: return "ENAMETOOLONG";
        case ENOTEMPTY: return "ENOTEMPTY";
        case EDQUOT: return "EDQUOT";
        case ESTALE: return "ESTALE";
        case EOVERFLOW: return "EOVERFLOW";
        case ENOTSUP: return "ENOTSUP";
        case ECANCELED: return "ECANCELED";
        case ETIMEDOUT: return "ETIMEDOUT";
        default: return "EIO";
    }
}

static void Output(NSDictionary *reply) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:reply options:0 error:NULL];
    const unsigned char *bytes = data.bytes;
    size_t left = data.length;
    while (left) {
        ssize_t written = write(STDOUT_FILENO, bytes, left);
        if (written < 0 && errno == EINTR) continue;
        if (written <= 0) _exit(EXIT_FAILURE);
        bytes += written;
        left -= (size_t)written;
    }
    if (write(STDOUT_FILENO, "\n", 1) != 1) _exit(EXIT_FAILURE);
}

static _Noreturn void Validation(void) {
    Output(@{ @"ok": @NO, @"code": @"VALIDATION", @"message": @"Invalid worker request." });
    exit(EXIT_FAILURE);
}

static _Noreturn void Fail(int code) {
    // Fixed messages intentionally exclude paths, request bytes and account data.
    Output(@{ @"ok": @NO, @"code": [NSString stringWithUTF8String:ErrorSymbol(code)],
              @"message": @"The requested filesystem operation was refused or failed." });
    exit(EXIT_FAILURE);
}

static void ExactKeys(id value, NSArray<NSString *> *keys) {
    if (![value isKindOfClass:[NSDictionary class]] || [value count] != keys.count) Validation();
    for (NSString *key in keys) if (![(NSDictionary *)value objectForKey:key]) Validation();
}

static uint64_t Integer(id value) {
    if (![value isKindOfClass:[NSNumber class]] || CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) Validation();
    double number = [value doubleValue];
    if (!isfinite(number) || number < 0 || number > (double)MaxSafeInteger || floor(number) != number) Validation();
    // NSDecimalNumber may retain more precision than doubleValue. Do not round
    // fractional or out-of-range JSON numbers into accepted integer identities.
    uint64_t integer = [value unsignedLongLongValue];
    if (integer > MaxSafeInteger || [value compare:@(integer)] != NSOrderedSame) Validation();
    return integer;
}

typedef struct { uint64_t dev; uint64_t ino; } Identity;

static Identity ParseIdentity(id value) {
    ExactKeys(value, @[@"dev", @"ino"]);
    Identity result = { Integer(value[@"dev"]), Integer(value[@"ino"]) };
    if (!result.ino) Validation();
    return result;
}

static NSString *String(id value) {
    if (![value isKindOfClass:[NSString class]]) Validation();
    return value;
}

static void ValidateName(NSString *name, NSString *format) {
    NSData *utf8 = [name dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
    if (!utf8 || !utf8.length || utf8.length > NAME_MAX ||
        memchr(utf8.bytes, 0, utf8.length) || [name containsString:@"/"] ||
        [name containsString:@"\\"] || [name containsString:@".."]) Validation();
    NSDictionary *extensions = @{ @"AU": @[@".component"], @"VST2": @[@".vst", @".vstbundle"],
                                  @"VST3": @[@".vst3"], @"CLAP": @[@".clap"], @"AAX": @[@".aaxplugin"] };
    for (NSString *suffix in extensions[format]) {
        if (name.length > suffix.length && [name.lowercaseString hasSuffix:suffix]) return;
    }
    Validation();
}

static void ValidateUUID(NSString *value) {
    NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
    if (data.length != 36) Validation();
    const unsigned char *bytes = data.bytes;
    for (int i = 0; i < 36; i++) {
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (bytes[i] != '-') Validation();
        } else if (!((bytes[i] >= '0' && bytes[i] <= '9') ||
                     (bytes[i] >= 'a' && bytes[i] <= 'f') || (bytes[i] >= 'A' && bytes[i] <= 'F'))) Validation();
    }
    if (bytes[14] != '4' || !(bytes[19] == '8' || bytes[19] == '9' ||
        bytes[19] == 'a' || bytes[19] == 'b' || bytes[19] == 'A' || bytes[19] == 'B')) Validation();
}

static NSDictionary *ParseRequest(const char *encoded) {
    size_t length = strnlen(encoded, EncodedLimit + 1);
    if (!length || length > EncodedLimit) Validation();
    NSString *base64 = [[NSString alloc] initWithBytes:encoded length:length encoding:NSASCIIStringEncoding];
    if (!base64) Validation();
    NSData *decoded = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
    if (!decoded || !decoded.length || decoded.length > RequestLimit ||
        ![[decoded base64EncodedStringWithOptions:0] isEqualToString:base64]) Validation();
    NSString *utf8 = [[NSString alloc] initWithData:decoded encoding:NSUTF8StringEncoding];
    if (!utf8 || memchr(decoded.bytes, 0, decoded.length)) Validation();
    id result = [NSJSONSerialization JSONObjectWithData:decoded options:0 error:NULL];
    if (![result isKindOfClass:[NSDictionary class]]) Validation();
    NSString *action = String(result[@"action"]);
    if ([action isEqualToString:@"authorize"]) ExactKeys(result, @[@"version", @"action", @"uid"]);
    else if ([action isEqualToString:@"batch"]) {
        ExactKeys(result, @[@"version", @"action", @"uid", @"batchId", @"manifestIdentity",
                            @"manifestBytes", @"requestCount", @"manifestDigest", @"operation", @"expiresAt"]);
        ValidateUUID(String(result[@"batchId"]));
        ParseIdentity(result[@"manifestIdentity"]);
        uint64_t bytes = Integer(result[@"manifestBytes"]);
        uint64_t count = Integer(result[@"requestCount"]);
        if (!bytes || bytes > ManifestLimit || !count || count > BatchLimit) Validation();
        uint64_t expires = Integer(result[@"expiresAt"]);
        uint64_t now = (uint64_t)(NSDate.date.timeIntervalSince1970 * 1000);
        if (expires < now || expires > now + 600000) Validation();
        NSString *digest = String(result[@"manifestDigest"]);
        if (digest.length != 64 || [digest rangeOfCharacterFromSet:
            [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location != NSNotFound ||
            ![@[@"move", @"delete"] containsObject:String(result[@"operation"])]) Validation();
    }
    else {
        NSArray *keys = @[@"version", @"action", @"uid", @"format", @"scope", @"bundleName",
                            @"entryId", @"identity", @"rootIdentity", @"entryIdentity"];
        ExactKeys(result, result[@"expiresAt"] ? [keys arrayByAddingObject:@"expiresAt"] : keys);
        if (![@[@"move", @"restore", @"delete"] containsObject:action]) Validation();
    }
    if (Integer(result[@"version"]) != 1) Validation();
    if (result[@"expiresAt"]) {
        uint64_t expires = Integer(result[@"expiresAt"]);
        uint64_t now = (uint64_t)(NSDate.date.timeIntervalSince1970 * 1000);
        if (expires < now || expires > now + 600000) Validation();
    }
    return result;
}

static struct stat Stat(int fd) {
    struct stat value;
    if (fstat(fd, &value) < 0) Fail(errno);
    return value;
}

static void PrivateDirectory(int fd, uid_t uid) {
    struct stat value = Stat(fd);
    if (!S_ISDIR(value.st_mode) || value.st_uid != uid || (value.st_mode & 07777) != 0700) Fail(EPERM);
}

static void MatchIdentity(struct stat value, Identity expected) {
    if ((uint64_t)value.st_dev != expected.dev || (uint64_t)value.st_ino != expected.ino) Fail(ESTALE);
}

static void MatchNode(struct stat value, struct stat expected) {
    if (value.st_dev != expected.st_dev || value.st_ino != expected.st_ino ||
        (value.st_mode & S_IFMT) != (expected.st_mode & S_IFMT)) Fail(ESTALE);
}

static int Duplicate(int fd) {
    int result = fcntl(fd, F_DUPFD_CLOEXEC, 0);
    if (result < 0) Fail(errno);
    return result;
}

static int OpenDirectoryAt(int parent, const char *name) {
    int result = openat(parent, name, DirectoryFlags);
    if (result < 0) Fail(errno);
    return result;
}

static int Walk(int parent, NSArray<NSString *> *parts) {
    int current = Duplicate(parent);
    for (NSString *part in parts) {
        int next = OpenDirectoryAt(current, part.fileSystemRepresentation);
        close(current);
        current = next;
    }
    return current;
}

static int OpenAbsoluteDirectory(NSString *absolute) {
    NSData *utf8 = [absolute dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
    if (!utf8 || utf8.length > PATH_MAX || memchr(utf8.bytes, 0, utf8.length) ||
        ![absolute hasPrefix:@"/"] || absolute.length < 2) Validation();
    NSArray<NSString *> *parts = [[absolute substringFromIndex:1] componentsSeparatedByString:@"/"];
    for (NSString *part in parts) {
        if (!part.length || [part isEqualToString:@"."] || [part isEqualToString:@".."] ||
            [part lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > NAME_MAX) Validation();
    }
    int base = open("/", DirectoryFlags);
    if (base < 0) Fail(errno);
    int result = Walk(base, parts);
    close(base);
    return result;
}

static struct stat NodeAt(int parent, const char *name) {
    struct stat value;
    if (fstatat(parent, name, &value, AT_SYMLINK_NOFOLLOW) < 0) Fail(errno);
    return value;
}

static void Sync(int fd) {
    int result;
    do { result = fsync(fd); } while (result < 0 && errno == EINTR);
    if (result < 0) Fail(errno);
}

// Revalidate the open directory's binding through all payload ancestors before
// each unlink. No path concatenation, realpath-following, or recursive vault
// deletion is used. A changed binding fails closed rather than chasing it.
typedef struct DirectoryAnchor {
    int fd;
    int parent;
    const char *name;
    struct stat identity;
    const struct DirectoryAnchor *ancestor;
} DirectoryAnchor;

static void CheckAnchor(const DirectoryAnchor *anchor) {
    if (anchor->ancestor) CheckAnchor(anchor->ancestor);
    MatchNode(Stat(anchor->fd), anchor->identity);
    MatchNode(NodeAt(anchor->parent, anchor->name), anchor->identity);
    if (anchor->identity.st_mode == (S_IFDIR | 0700)) {
        // Private administrative parents must not become shared mid-operation.
        PrivateDirectory(anchor->fd, anchor->identity.st_uid);
    }
}

static void DeleteContents(const DirectoryAnchor *anchor, dev_t volume, unsigned depth) {
    if (depth > DepthLimit) Fail(ELOOP);
    CheckAnchor(anchor);
    DIR *stream = fdopendir(Duplicate(anchor->fd));
    if (!stream) Fail(errno);
    for (;;) {
        errno = 0;
        struct dirent *item = readdir(stream);
        if (!item) {
            int failure = errno;
            closedir(stream);
            if (failure) Fail(failure);
            return;
        }
        const char *name = item->d_name;
        if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
        if (!*name || strnlen(name, NAME_MAX + 1) > NAME_MAX || strchr(name, '/')) Fail(EINVAL);
        CheckAnchor(anchor);
        struct stat before = NodeAt(anchor->fd, name);
        if (before.st_dev != volume) Fail(EXDEV);
        if (S_ISDIR(before.st_mode)) {
            int child = OpenDirectoryAt(anchor->fd, name);
            MatchNode(Stat(child), before);
            DirectoryAnchor nested = { child, anchor->fd, name, before, anchor };
            DeleteContents(&nested, volume, depth + 1);
            CheckAnchor(&nested);
            if (unlinkat(anchor->fd, name, AT_REMOVEDIR) < 0) Fail(errno);
            close(child);
        } else {
            // Symlinks (including dangling and cyclic ones) are unlinked as
            // objects. They are never opened, stat-followed, or traversed.
            CheckAnchor(anchor);
            MatchNode(NodeAt(anchor->fd, name), before);
            if (unlinkat(anchor->fd, name, 0) < 0) Fail(errno);
        }
        Sync(anchor->fd);
    }
}

// Pure semantic validation is shared with the single-operation path. A batch
// validates every item before spawning even its first mutating child. Filesystem
// identities are intentionally checked independently by each normal child.
static void ValidateOperation(NSDictionary *request, uid_t uid) {
    NSArray *keys = @[@"version", @"action", @"uid", @"format", @"scope", @"bundleName",
                         @"entryId", @"identity", @"rootIdentity", @"entryIdentity"];
    ExactKeys(request, request[@"expiresAt"] ? [keys arrayByAddingObject:@"expiresAt"] : keys);
    if (request[@"expiresAt"] && Integer(request[@"expiresAt"]) < (uint64_t)(NSDate.date.timeIntervalSince1970 * 1000)) Fail(ETIMEDOUT);
    if (Integer(request[@"version"]) != 1 || Integer(request[@"uid"]) != uid ||
        ![@[@"move", @"restore", @"delete"] containsObject:String(request[@"action"])]) Validation();
    NSString *format = String(request[@"format"]);
    if (![@[@"AU", @"VST2", @"VST3", @"CLAP", @"AAX"] containsObject:format] ||
        ![@[@"System", @"User"] containsObject:String(request[@"scope"])]) Validation();
    ValidateName(String(request[@"bundleName"]), format);
    ValidateUUID(String(request[@"entryId"]));
    ParseIdentity(request[@"identity"]);
    ParseIdentity(request[@"rootIdentity"]);
    ParseIdentity(request[@"entryIdentity"]);
}

static void ManifestStat(struct stat value, uid_t uid, Identity identity, uint64_t bytes) {
    if (!S_ISREG(value.st_mode) || value.st_uid != uid ||
        (value.st_mode & 07777) != 0600 || value.st_nlink != 1) Fail(EPERM);
    MatchIdentity(value, identity);
    if (value.st_size < 1 || (uint64_t)value.st_size != bytes) Fail(ESTALE);
}

static void StableManifest(struct stat before, struct stat after) {
    MatchNode(after, before);
    if (before.st_size != after.st_size || before.st_uid != after.st_uid ||
        before.st_gid != after.st_gid || before.st_mode != after.st_mode ||
        before.st_nlink != after.st_nlink ||
        before.st_mtimespec.tv_sec != after.st_mtimespec.tv_sec ||
        before.st_mtimespec.tv_nsec != after.st_mtimespec.tv_nsec ||
        before.st_ctimespec.tv_sec != after.st_ctimespec.tv_sec ||
        before.st_ctimespec.tv_nsec != after.st_ctimespec.tv_nsec) Fail(ESTALE);
}

static NSArray<NSDictionary *> *ReadBatch(NSDictionary *descriptor, int home, uid_t uid) {
    if (Integer(descriptor[@"expiresAt"]) < (uint64_t)(NSDate.date.timeIntervalSince1970 * 1000)) Fail(ETIMEDOUT);
    NSString *filename = [descriptor[@"batchId"] stringByAppendingString:@".json"];
    Identity identity = ParseIdentity(descriptor[@"manifestIdentity"]);
    uint64_t bytes = Integer(descriptor[@"manifestBytes"]);
    int support = Walk(home, @[@"Library", @"Application Support"]);
    int profile = OpenDirectoryAt(support, "Audio Plugin Manager");
    PrivateDirectory(profile, uid);
    int directory = OpenDirectoryAt(profile, "AdministrativeRequests");
    PrivateDirectory(directory, uid);
    DirectoryAnchor profileAnchor = { profile, support, "Audio Plugin Manager", Stat(profile), NULL };
    DirectoryAnchor directoryAnchor = { directory, profile, "AdministrativeRequests", Stat(directory), &profileAnchor };
    CheckAnchor(&directoryAnchor);
    struct stat before = NodeAt(directory, filename.fileSystemRepresentation);
    ManifestStat(before, uid, identity, bytes);
    // O_NONBLOCK prevents a swapped FIFO from blocking before fstat rejects it.
    int file = openat(directory, filename.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (file < 0) Fail(errno);
    struct stat opened = Stat(file);
    ManifestStat(opened, uid, identity, bytes);
    StableManifest(before, opened);
    NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)bytes];
    size_t offset = 0;
    while (offset < bytes) {
        ssize_t count = read(file, (unsigned char *)data.mutableBytes + offset, (size_t)bytes - offset);
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) Fail(errno);
        if (!count) Fail(ESTALE);
        offset += (size_t)count;
    }
    unsigned char extra;
    ssize_t tail;
    do { tail = read(file, &extra, 1); } while (tail < 0 && errno == EINTR);
    if (tail < 0) Fail(errno);
    if (tail) Fail(ESTALE);
    struct stat after = Stat(file);
    ManifestStat(after, uid, identity, bytes);
    StableManifest(opened, after);
    CheckAnchor(&directoryAnchor);
    struct stat bound = NodeAt(directory, filename.fileSystemRepresentation);
    ManifestStat(bound, uid, identity, bytes);
    StableManifest(after, bound);
    close(file);
    close(directory);
    close(profile);
    close(support);

    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hex = [NSMutableString stringWithCapacity:64];
    for (unsigned i = 0; i < sizeof(digest); i++) [hex appendFormat:@"%02x", digest[i]];
    if (![hex isEqualToString:descriptor[@"manifestDigest"]]) Fail(ESTALE);
    if (![[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ||
        memchr(data.bytes, 0, data.length)) Validation();
    id manifest = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    ExactKeys(manifest, @[@"version", @"requests"]);
    if (Integer(manifest[@"version"]) != 1 || ![manifest[@"requests"] isKindOfClass:[NSArray class]]) Validation();
    NSArray *requests = manifest[@"requests"];
    if (!requests.count || requests.count > BatchLimit || requests.count != Integer(descriptor[@"requestCount"])) Validation();
    NSMutableSet *entries = [NSMutableSet setWithCapacity:requests.count];
    NSMutableSet *sources = [NSMutableSet setWithCapacity:requests.count];
    NSString *action = nil;
    for (id request in requests) {
        ValidateOperation(request, uid);
        NSString *current = request[@"action"];
        if (![current isEqualToString:descriptor[@"operation"]] || (action && ![current isEqualToString:action])) Validation();
        action = current;
        // UUIDs and the default macOS volume's source names are case-insensitive.
        NSString *entry = [request[@"entryId"] lowercaseString];
        NSArray *source = @[request[@"format"], request[@"scope"],
                            [[request[@"bundleName"] precomposedStringWithCanonicalMapping] lowercaseString]];
        if ([entries containsObject:entry] || ([current isEqualToString:@"move"] && [sources containsObject:source])) Validation();
        [entries addObject:entry];
        [sources addObject:source];
    }
    return requests;
}

static NSString *OwnExecutable(uid_t uid) {
    char buffer[PATH_MAX + 1];
    uint32_t length = sizeof(buffer);
    if (_NSGetExecutablePath(buffer, &length) != 0) Fail(ENAMETOOLONG);
    NSString *executable = [NSString stringWithUTF8String:buffer];
    if (!executable || ![executable hasPrefix:@"/"]) Validation();
    NSString *name = executable.lastPathComponent;
    if (!name.length || [name isEqualToString:@"."] || [name isEqualToString:@".."]) Validation();
    int parent = OpenAbsoluteDirectory(executable.stringByDeletingLastPathComponent);
#ifdef AUDIOPLUGINS_TESTING
    uid_t owner = uid;
#else
    (void)uid;
    uid_t owner = 0;
#endif
    // Production is the coordinator's root-owned, private temporary bootstrap,
    // never a writable app/cache executable. No shell or caller executable path.
    PrivateDirectory(parent, owner);
    struct stat binary = NodeAt(parent, name.fileSystemRepresentation);
    if (!S_ISREG(binary.st_mode) || binary.st_uid != owner || binary.st_nlink != 1 ||
        (binary.st_mode & (07000 | 0022)) || !(binary.st_mode & S_IXUSR)) Fail(EPERM);
    close(parent);
    return executable;
}

static NSDictionary *ChildFailure(int code) {
    return @{ @"ok": @NO, @"code": [NSString stringWithUTF8String:ErrorSymbol(code)],
              @"message": @"The requested filesystem operation was refused or failed." };
}

static BOOL ChildKeys(id value, NSArray *keys) {
    if (![value isKindOfClass:[NSDictionary class]] || [value count] != keys.count) return NO;
    for (NSString *key in keys) if (!value[key]) return NO;
    return YES;
}

static BOOL ChildCode(id code) {
    if (![code isKindOfClass:[NSString class]] || [code length] < 2 || [code length] > 64) return NO;
    NSData *ascii = [code dataUsingEncoding:NSASCIIStringEncoding allowLossyConversion:NO];
    if (!ascii || ascii.length != [code length]) return NO;
    const unsigned char *bytes = ascii.bytes;
    if (bytes[0] < 'A' || bytes[0] > 'Z') return NO;
    for (NSUInteger i = 1; i < ascii.length; i++) {
        if (!((bytes[i] >= 'A' && bytes[i] <= 'Z') || (bytes[i] >= '0' && bytes[i] <= '9') || bytes[i] == '_')) return NO;
    }
    return YES;
}

static uint64_t MonotonicMilliseconds(void) {
    struct timespec value;
    if (clock_gettime(CLOCK_MONOTONIC, &value) < 0) Fail(errno);
    return (uint64_t)value.tv_sec * 1000 + (uint64_t)value.tv_nsec / 1000000;
}

static NSDictionary *RunChild(NSString *executable, NSDictionary *request, NSString *fixture, uint64_t deadline) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:request options:0 error:NULL];
    NSString *encoded = [data base64EncodedStringWithOptions:0];
    if (!data || !data.length || data.length > RequestLimit) return ChildFailure(EINVAL);
    char *arguments[5];
    arguments[0] = (char *)executable.fileSystemRepresentation;
#ifdef AUDIOPLUGINS_TESTING
    arguments[1] = "--fixture-root";
    arguments[2] = (char *)fixture.fileSystemRepresentation;
    arguments[3] = (char *)encoded.UTF8String;
    arguments[4] = NULL;
#else
    (void)fixture;
    arguments[1] = (char *)encoded.UTF8String;
    arguments[2] = NULL;
#endif
    // No inherited HOME, DYLD_*, NODE_*, environment-based configuration or
    // credentials. The normal worker resolves the invoking uid via getpwuid.
    char *environment[] = { "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LANG=C", "LC_ALL=C", NULL };
    int pipefd[2];
    if (pipe(pipefd) < 0) return ChildFailure(errno);
    // Keep pipe descriptors clear of stdio even if the caller closed stdin.
    int reader = fcntl(pipefd[0], F_DUPFD_CLOEXEC, 3);
    int failure = reader < 0 ? errno : 0;
    int writer = failure ? -1 : fcntl(pipefd[1], F_DUPFD_CLOEXEC, 3);
    if (writer < 0 && !failure) failure = errno;
    close(pipefd[0]);
    close(pipefd[1]);
    if (failure) {
        if (reader >= 0) close(reader);
        return ChildFailure(failure);
    }
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attributes;
    failure = posix_spawn_file_actions_init(&actions);
    if (failure) { close(reader); close(writer); return ChildFailure(failure); }
    failure = posix_spawnattr_init(&attributes);
    if (failure) {
        posix_spawn_file_actions_destroy(&actions);
        close(reader); close(writer);
        return ChildFailure(failure);
    }
    if (!failure) failure = posix_spawnattr_setflags(&attributes, POSIX_SPAWN_CLOEXEC_DEFAULT);
    if (!failure) failure = posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
    if (!failure) failure = posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
    if (!failure) failure = posix_spawn_file_actions_adddup2(&actions, writer, STDOUT_FILENO);
    if (!failure) failure = posix_spawn_file_actions_addclose(&actions, reader);
    if (!failure) failure = posix_spawn_file_actions_addclose(&actions, writer);
    pid_t child = -1;
    if (!failure) failure = posix_spawn(&child, executable.fileSystemRepresentation, &actions, &attributes, arguments, environment);
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attributes);
    close(writer);
    if (failure) { close(reader); return ChildFailure(failure); }
    unsigned char output[ChildOutputLimit + 1];
    size_t used = 0;
    BOOL ended = NO, eof = NO;
    int status = 0;
    if (fcntl(reader, F_SETFL, O_NONBLOCK) < 0) failure = errno;
    while (!failure && !(ended && eof)) {
        uint64_t now = MonotonicMilliseconds();
        if (now >= deadline) { failure = ETIMEDOUT; break; }
        if (!ended) {
            pid_t waited = waitpid(child, &status, WNOHANG);
            if (waited == child) ended = YES;
            else if (waited < 0 && errno != EINTR) { failure = errno; break; }
        }
        if (ended && eof) break;
        if (reader >= FD_SETSIZE) { failure = EMFILE; break; }
        fd_set readable;
        FD_ZERO(&readable);
        if (!eof) FD_SET(reader, &readable);
        // Bounded wait even after stdout EOF: a child may close stdout then hang.
        uint64_t delay = MIN((uint64_t)(eof ? 1 : 20), deadline - now);
        struct timeval wait = { 0, (suseconds_t)(delay * 1000) };
        int ready = select(eof ? 0 : reader + 1, &readable, NULL, NULL, &wait);
        if (ready < 0 && errno == EINTR) continue;
        if (ready < 0) { failure = errno; break; }
        if (!eof && ready) {
            ssize_t count = read(reader, output + used, sizeof(output) - used);
            if (count < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            if (count < 0) { failure = errno; break; }
            if (!count) eof = YES;
            else { used += (size_t)count; if (used > ChildOutputLimit) failure = EFBIG; }
        }
    }
    close(reader);
    if (!ended) {
        if (failure) kill(child, SIGKILL);
        pid_t waited;
        do { waited = waitpid(child, &status, 0); } while (waited < 0 && errno == EINTR);
        if (waited < 0 && !failure) failure = errno;
    }
    if (failure) return ChildFailure(failure);
    if (!WIFEXITED(status)) return ChildFailure(EIO);
    NSData *response = [NSData dataWithBytes:output length:used];
    id reply = [NSJSONSerialization JSONObjectWithData:response options:0 error:NULL];
    if (![reply isKindOfClass:[NSDictionary class]] || !reply[@"ok"] ||
        CFGetTypeID((__bridge CFTypeRef)reply[@"ok"]) != CFBooleanGetTypeID()) return ChildFailure(EIO);
    if (WEXITSTATUS(status) == 0 && [reply[@"ok"] boolValue] &&
        ChildKeys(reply, @[@"ok", @"action"]) && [reply[@"action"] isEqual:request[@"action"]]) {
        return @{ @"ok": @YES };
    }
    if (WEXITSTATUS(status) == 1 && ![reply[@"ok"] boolValue] &&
        ChildKeys(reply, @[@"ok", @"code", @"message"]) && ChildCode(reply[@"code"]) &&
        [reply[@"message"] isKindOfClass:[NSString class]] && [reply[@"message"] length] <= 256) {
        // Keep the result bounded and path/account-free, including failures from
        // any future single-worker implementation. Only its validated code flows through.
        return @{ @"ok": @NO, @"code": reply[@"code"],
                  @"message": @"The requested filesystem operation was refused or failed." };
    }
    return ChildFailure(EIO);
}

static NSDictionary *Batch(NSDictionary *descriptor, int home, uid_t uid, NSString *fixture) {
    NSArray *requests = ReadBatch(descriptor, home, uid);
    NSString *executable = OwnExecutable(uid);
    NSMutableArray *results = [NSMutableArray arrayWithCapacity:requests.count];
    uint64_t deadline = MonotonicMilliseconds() + 600000;
    BOOL stopped = NO;
    for (NSDictionary *request in requests) {
        @autoreleasepool {
            if (MonotonicMilliseconds() >= deadline) stopped = YES;
            NSMutableDictionary *result = [stopped ? ChildFailure(ECANCELED) :
                RunChild(executable, request, fixture, MIN(deadline, MonotonicMilliseconds() + 120000)) mutableCopy];
            if ([result[@"code"] isEqualToString:@"ETIMEDOUT"]) stopped = YES;
            result[@"entryId"] = request[@"entryId"];
            result[@"action"] = request[@"action"];
            [results addObject:result];
        }
    }
    NSDictionary *reply = @{ @"ok": @YES, @"action": @"batch", @"results": results };
    // At most 1000 UUIDs, fixed actions/messages and bounded ASCII codes; the
    // bound holds before mutation too, not just as a final serialization check.
    NSData *output = [NSJSONSerialization dataWithJSONObject:reply options:0 error:NULL];
    if (!output || output.length + 1 > BatchOutputLimit) Fail(EFBIG);
    return reply;
}

static void Operate(NSDictionary *request, int home, int system, uid_t uid) {
    // The process owns termination; never kill only the outer authorization
    // transport while this privileged worker could continue mutating files.
    alarm(120);
    ValidateOperation(request, uid);
    NSString *format = String(request[@"format"]);
    NSString *scope = String(request[@"scope"]);
    NSString *name = String(request[@"bundleName"]);
    NSString *entryId = String(request[@"entryId"]);
    NSDictionary *roots = @{ @"AU": @[@"Library", @"Audio", @"Plug-Ins", @"Components"],
        @"VST2": @[@"Library", @"Audio", @"Plug-Ins", @"VST"],
        @"VST3": @[@"Library", @"Audio", @"Plug-Ins", @"VST3"],
        @"CLAP": @[@"Library", @"Audio", @"Plug-Ins", @"CLAP"],
        @"AAX": @[@"Library", @"Application Support", @"Avid", @"Audio", @"Plug-Ins"] };
    if (!roots[format] || ![@[@"System", @"User"] containsObject:scope]) Validation();
    ValidateName(name, format);
    ValidateUUID(entryId);
    Identity payloadIdentity = ParseIdentity(request[@"identity"]);
    Identity rootIdentity = ParseIdentity(request[@"rootIdentity"]);
    Identity entryIdentity = ParseIdentity(request[@"entryIdentity"]);

    int root = Walk([scope isEqualToString:@"System"] ? system : home, roots[format]);
    MatchIdentity(Stat(root), rootIdentity);
    int support = Walk(home, @[@"Library", @"Application Support"]);
    int profile = OpenDirectoryAt(support, "Audio Plugin Manager");
    PrivateDirectory(profile, uid);
    int vault = OpenDirectoryAt(profile, "PluginTrash");
    PrivateDirectory(vault, uid);
    int entry = OpenDirectoryAt(vault, entryId.fileSystemRepresentation);
    PrivateDirectory(entry, uid);
    MatchIdentity(Stat(entry), entryIdentity);
    DirectoryAnchor profileAnchor = { profile, support, "Audio Plugin Manager", Stat(profile), NULL };
    DirectoryAnchor vaultAnchor = { vault, profile, "PluginTrash", Stat(vault), &profileAnchor };
    DirectoryAnchor entryAnchor = { entry, vault, entryId.fileSystemRepresentation, Stat(entry), &vaultAnchor };
    CheckAnchor(&entryAnchor);

    NSString *action = request[@"action"];
    BOOL moving = [action isEqualToString:@"move"];
    int from = moving ? root : entry;
    int to = moving ? entry : root;
    const char *source = moving ? name.fileSystemRepresentation : "payload";
    const char *destination = moving ? "payload" : name.fileSystemRepresentation;
    struct stat payload = NodeAt(from, source);
    if (!S_ISDIR(payload.st_mode)) Fail(ENOTDIR);
    MatchIdentity(payload, payloadIdentity);
    if (payload.st_dev != Stat(entry).st_dev) Fail(EXDEV);

    if ([action isEqualToString:@"delete"]) {
        int directory = OpenDirectoryAt(entry, "payload");
        MatchNode(Stat(directory), payload);
        DirectoryAnchor anchor = { directory, entry, "payload", payload, &entryAnchor };
        DeleteContents(&anchor, payload.st_dev, 0);
        PrivateDirectory(profile, uid);
        PrivateDirectory(vault, uid);
        PrivateDirectory(entry, uid);
        MatchIdentity(Stat(entry), entryIdentity);
        CheckAnchor(&anchor);
        if (unlinkat(entry, "payload", AT_REMOVEDIR) < 0) Fail(errno);
        Sync(entry);
        close(directory);
    } else {
        if (Stat(root).st_dev != Stat(entry).st_dev) Fail(EXDEV);
        PrivateDirectory(profile, uid);
        PrivateDirectory(vault, uid);
        PrivateDirectory(entry, uid);
        MatchIdentity(Stat(root), rootIdentity);
        MatchIdentity(Stat(entry), entryIdentity);
        CheckAnchor(&entryAnchor);
        MatchNode(NodeAt(from, source), payload);
        // Atomic no-replace semantics for files, directories and symlinks.
        // Do not reserve a destination directory or fall back to copy/delete.
        if (renameatx_np(from, source, to, destination, RENAME_EXCL) < 0) Fail(errno);
        Sync(from);
        Sync(to);
    }
    close(entry);
    close(vault);
    close(profile);
    close(support);
    close(root);
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        @try {
#ifdef AUDIOPLUGINS_TESTING
            // A fixture-capable binary must never function as a root helper,
            // even if accidentally embedded or launched by an administrator.
            if (geteuid() == 0 || getuid() != geteuid()) Fail(EPERM);
            if (argc != 4 || strcmp(argv[1], "--fixture-root")) Validation();
            const char *encoded = argv[3];
#else
            if (argc != 2 || !strcmp(argv[1], "--fixture-root")) Validation();
            if (geteuid() != 0) Fail(EPERM);
            const char *encoded = argv[1];
#endif
            NSDictionary *request = ParseRequest(encoded);
            uint64_t number = Integer(request[@"uid"]);
            if (number < 500 || number >= UINT_MAX || number == (uid_t)-2) Validation();
            uid_t uid = (uid_t)number;
            struct passwd *account = getpwuid(uid);
            if (!account || !account->pw_dir || !account->pw_dir[0] || !strcmp(account->pw_name, "nobody")) Validation();
            NSString *accountHome = [NSString stringWithUTF8String:account->pw_dir];
            if (!accountHome || ![accountHome hasPrefix:@"/"] || accountHome.length < 2) Validation();
#ifdef AUDIOPLUGINS_TESTING
            if (uid != getuid()) Validation();
            NSString *basePath = [NSString stringWithUTF8String:argv[2]];
            if (!basePath) Validation();
            int base = OpenAbsoluteDirectory(basePath);
            PrivateDirectory(base, uid);
#endif
            NSString *action = request[@"action"];
            NSDictionary *reply = nil;
            if (![action isEqualToString:@"authorize"]) {
#ifdef AUDIOPLUGINS_TESTING
                int home = OpenDirectoryAt(base, "home");
                NSString *fixturePath = basePath;
#else
                int home = OpenAbsoluteDirectory(accountHome);
                NSString *fixturePath = nil;
#endif
                if (Stat(home).st_uid != uid) Fail(EPERM);
                if ([action isEqualToString:@"batch"]) reply = Batch(request, home, uid, fixturePath);
                else {
#ifdef AUDIOPLUGINS_TESTING
                    int system = OpenDirectoryAt(base, "system");
#else
                    int system = open("/", DirectoryFlags);
                    if (system < 0) Fail(errno);
#endif
                    Operate(request, home, system, uid);
                    close(system);
                }
                close(home);
            }
#ifdef AUDIOPLUGINS_TESTING
            close(base);
#endif
            Output(reply ?: @{ @"ok": @YES, @"action": action });
            return EXIT_SUCCESS;
        } @catch (__unused NSException *exception) {
            Validation();
        }
    }
}
